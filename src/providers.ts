import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import {
	buildChatPrompt,
	buildPrompt,
	CHAT_SYSTEM_PROMPT,
	type ChatInput,
	compactChatInput,
	compactReviewInput,
	type ReviewInput,
	ReviewResult,
	SYSTEM_PROMPT,
} from "./review.js";

export const PROVIDERS = ["gemini", "anthropic", "groq"] as const;
export type Provider = (typeof PROVIDERS)[number];

export const DEFAULT_MODEL: Record<Provider, string> = {
	// Empty means: pick the newest stable Flash model the key can use.
	gemini: "",
	anthropic: "claude-opus-5-5",
	// Empty means: pick the best production model the key can use.
	groq: "",
};

/** Environment variable or repository secret that holds each provider's key. */
export const API_KEY_ENV: Record<Provider, string> = {
	gemini: "GEMINI_API_KEY",
	anthropic: "ANTHROPIC_API_KEY",
	groq: "GROQ_API_KEY",
};

/** Default effort: deep for Claude; moderate for Groq, whose free tier has few tokens per minute. */
export const DEFAULT_EFFORT: Record<Provider, Effort> = { gemini: "high", anthropic: "high", groq: "medium" };

/** Characters of full-file context to send by default. Groq's free tier allows about 8,000 tokens a minute. */
export const DEFAULT_CONTEXT_CHARS: Record<Provider, number> = { gemini: 200_000, anthropic: 200_000, groq: 24_000 };

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export interface ProviderOptions {
	provider: Provider;
	apiKey: string;
	model: string;
	effort: Effort;
}

/** A failure the person running the workflow can fix; shown without a stack trace. */
export class ReviewError extends Error {}

/** The request was more than the provider accepts at once; a smaller prompt may pass. */
export class TooLargeError extends ReviewError {
	constructor(
		message: string,
		/** Share of the prompt that would fit, from 0 to 1, when the provider says. */
		readonly fit?: number,
	) {
		super(message);
	}
}

/** Rough token count of text: about 3.5 characters a token for code and English. */
export function estimateTokens(text: string): number {
	return Math.ceil(text.length / 3.5);
}

export interface Generation<T> {
	value: T;
	/** The model that produced the value, after any automatic choice. */
	model: string;
}

const TOO_LARGE_ADVICE =
	"Split the pull request, or use a provider with a larger limit (Gemini's free tier, or a paid Groq or Anthropic plan).";

/**
 * Review the change. When the provider refuses the prompt as too large, try
 * again with less surrounding context; the diff itself is always sent whole.
 */
export async function generateReview(input: ReviewInput, options: ProviderOptions): Promise<Generation<ReviewResult>> {
	let current = input;
	for (let level = 1; ; level++) {
		try {
			const result = await generate(
				{ system: SYSTEM_PROMPT, prompt: buildPrompt(current), schema: ReviewResult, maxTokens: 32000 },
				options,
			);
			if (level === 1) return result;
			const note = current.files.length === 0 ? "diff only" : "without the file list and imported files";
			return { ...result, model: `${result.model} (${note}, to fit the provider's limit)` };
		} catch (error) {
			if (!(error instanceof TooLargeError)) throw error;
			const smaller = compactReviewInput(input, level);
			if (!smaller) throw new ReviewError(`${error.message} Even the diff alone is too large. ${TOO_LARGE_ADVICE}`);
			console.log(`${error.message} Retrying with less context.`);
			current = smaller;
		}
	}
}

export async function generateAnswer(input: ChatInput, options: ProviderOptions): Promise<Generation<string>> {
	let current = input;
	for (let level = 1; ; level++) {
		try {
			return await generate({ system: CHAT_SYSTEM_PROMPT, prompt: buildChatPrompt(current), maxTokens: 8000 }, options);
		} catch (error) {
			if (!(error instanceof TooLargeError)) throw error;
			const smaller = compactChatInput(current, level, error.fit);
			if (!smaller) throw new ReviewError(`${error.message} ${TOO_LARGE_ADVICE}`);
			console.log(`${error.message} Retrying with a shorter diff.`);
			current = smaller;
		}
	}
}

interface Request<T> {
	system: string;
	prompt: string;
	/** Structured output; without it the answer is Markdown text. */
	schema?: z.ZodType<T>;
	maxTokens: number;
}

async function generate<T>(request: Request<T>, options: ProviderOptions): Promise<Generation<T>> {
	if (options.provider === "groq") return withGroq(request, options);
	return options.provider === "gemini" ? withGemini(request, options) : withClaude(request, options);
}

// ---------------------------------------------------------------- Gemini

/**
 * Order the usable Gemini Flash models best first: stable "gemini-X-flash"
 * models newest first, then preview Flash variants. Lite and media models are
 * left out. Names may carry the "models/" prefix.
 */
export function geminiCandidates(names: string[]): string[] {
	const bare = names.map((n) => n.replace(/^models\//, ""));
	const version = (n: string) => Number(/^gemini-(\d+(?:\.\d+)?)/.exec(n)?.[1] ?? 0);
	const byVersion = (list: string[]) => [...new Set(list)].sort((a, b) => version(b) - version(a));
	const stable = byVersion(bare.filter((n) => /^gemini-\d+(\.\d+)?-flash$/.test(n)));
	const other = byVersion(
		bare.filter((n) => /^gemini-\d+(\.\d+)?-flash/.test(n) && !/(image|audio|tts|live|lite)/.test(n)),
	).filter((n) => !stable.includes(n));
	return [...stable, ...other];
}

async function geminiModels(ai: GoogleGenAI, requested: string): Promise<string[]> {
	if (requested) return [requested];
	const names: string[] = [];
	try {
		for await (const model of await ai.models.list({ config: { pageSize: 100 } })) {
			if (model.name && (model.supportedActions ?? []).includes("generateContent")) names.push(model.name);
		}
	} catch (error) {
		const status = (error as { status?: number }).status;
		const invalidKey = status === 401 || status === 403 || /API_KEY_INVALID/.test(String(error));
		if (invalidKey) throw new ReviewError("Gemini rejected the API key. Check GEMINI_API_KEY.");
		throw error;
	}
	const candidates = geminiCandidates(names).slice(0, 2);
	if (candidates.length === 0) {
		throw new ReviewError("No Gemini Flash model is available for this API key. Set the model input.");
	}
	return candidates;
}

/** Busy, rate-limited, or flaky responses that are worth another try. */
const RETRYABLE = new Set([429, 500, 502, 503, 504]);
const RETRY_DELAYS_MS = [10_000, 30_000];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Attempt<T> = { ok: true; value: T } | { ok: false; problem: string; retry: boolean };

async function withGemini<T>(request: Request<T>, options: ProviderOptions): Promise<Generation<T>> {
	const ai = new GoogleGenAI({ apiKey: options.apiKey });
	const models = await geminiModels(ai, options.model);
	let lastProblem = "";
	// Each model gets one try plus a retry per delay; then the next model is tried.
	for (const model of models) {
		console.log(`Using Gemini model ${model}.`);
		for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
			if (attempt > 0) {
				const delay = RETRY_DELAYS_MS[attempt - 1] ?? 30_000;
				console.log(`${lastProblem} Retrying in ${delay / 1000} s.`);
				await sleep(delay);
			}
			const result = await askGemini(ai, model, request);
			if (result.ok) return { value: result.value, model };
			lastProblem = result.problem;
			if (!result.retry) break;
		}
	}
	throw new ReviewError(`${lastProblem} Re-run the job later.`);
}

async function askGemini<T>(ai: GoogleGenAI, model: string, request: Request<T>): Promise<Attempt<T>> {
	let text: string | undefined;
	try {
		const response = await ai.models.generateContent({
			model,
			contents: request.prompt,
			config: {
				systemInstruction: request.system,
				maxOutputTokens: request.maxTokens,
				...(request.schema
					? { responseMimeType: "application/json", responseJsonSchema: z.toJSONSchema(request.schema) }
					: {}),
			},
		});
		text = response.text;
	} catch (error) {
		const status = (error as { status?: number }).status;
		if (status === 401 || status === 403 || /API_KEY_INVALID/.test(String(error))) {
			throw new ReviewError(`Gemini rejected the API key (${status}). Check the GEMINI_API_KEY secret.`);
		}
		if (status === 400 && /exceeds the maximum number of tokens|input token count|too long/i.test(String(error))) {
			throw new TooLargeError(`The prompt is too large for Gemini ${model}.`);
		}
		if (status === 400 || status === 404) {
			return { ok: false, problem: `Gemini rejected the request for ${model} (${status}).`, retry: false };
		}
		if (status !== undefined && RETRYABLE.has(status)) {
			const why = status === 429 ? "is over its free-tier limit" : "is busy";
			return { ok: false, problem: `Gemini ${model} ${why} (${status}).`, retry: true };
		}
		throw error;
	}
	if (!text) return { ok: false, problem: `Gemini ${model} returned no answer.`, retry: true };
	if (!request.schema) return { ok: true, value: text as T };
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		return { ok: false, problem: `Gemini ${model} returned malformed JSON.`, retry: true };
	}
	const parsed = request.schema.safeParse(json);
	if (!parsed.success) return { ok: false, problem: `Gemini ${model}'s answer had the wrong shape.`, retry: true };
	return { ok: true, value: parsed.data };
}

// ---------------------------------------------------------------- Claude

// Non-streaming requests must be expected to finish within 10 minutes, so
// max_tokens stays at 16000.
const CLAUDE_MAX_TOKENS = 16000;

async function withClaude<T>(request: Request<T>, options: ProviderOptions): Promise<Generation<T>> {
	const client = new Anthropic({ apiKey: options.apiKey });
	const common = {
		model: options.model,
		max_tokens: Math.min(request.maxTokens, CLAUDE_MAX_TOKENS),
		// If the model declines, the API retries on a fallback model in the same call.
		betas: ["server-side-fallback-2026-07-01"],
		fallbacks: "default" as const,
		system: request.system,
		messages: [{ role: "user" as const, content: request.prompt }],
	};
	try {
		if (request.schema) {
			const response = await client.beta.messages.parse({
				...common,
				output_config: { effort: options.effort, format: betaZodOutputFormat(request.schema) },
			});
			checkStop(response.stop_reason);
			if (!response.parsed_output) throw new ReviewError("Claude returned no structured answer. Re-run the job.");
			return { value: response.parsed_output as T, model: response.model };
		}
		const response = await client.beta.messages.create({ ...common, output_config: { effort: options.effort } });
		checkStop(response.stop_reason);
		const text = response.content
			.filter((block) => block.type === "text")
			.map((block) => block.text)
			.join("\n")
			.trim();
		if (!text) throw new ReviewError("Claude returned no answer. Re-run the job.");
		return { value: text as T, model: response.model };
	} catch (error) {
		if (error instanceof Anthropic.AuthenticationError) throw new ReviewError("The Anthropic API key was rejected.");
		if (error instanceof Anthropic.RateLimitError) throw new ReviewError("Anthropic rate limit reached. Re-run later.");
		if (error instanceof Anthropic.BadRequestError && /prompt is too long/i.test(error.message)) {
			throw new TooLargeError(`The prompt is too long for ${options.model}.`);
		}
		throw error;
	}
}

function checkStop(reason: string | null): void {
	if (reason === "refusal") throw new ReviewError("The model declined to answer for this change.");
	if (reason === "max_tokens") throw new ReviewError("The answer was cut off at the output limit. Re-run the job.");
}

// ---------------------------------------------------------------- Groq

const GROQ_API = process.env.GROQ_BASE_URL ?? "https://api.groq.com/openai/v1";

/** Production models, best reviewer first. */
const GROQ_PREFERRED = ["openai/gpt-oss-120b", "llama-3.3-70b-versatile", "openai/gpt-oss-20b"];

/** The preferred models the key can use, best first. */
export function groqCandidates(available: string[]): string[] {
	const ids = new Set(available);
	return GROQ_PREFERRED.filter((id) => ids.has(id));
}

/** Models that follow a JSON schema exactly (strict structured outputs). */
function groqStrict(model: string): boolean {
	return /^openai\/gpt-oss-(20b|120b)$/.test(model) || model.startsWith("qwen/");
}

/** Groq's strict mode takes plain schemas: no $schema key and no numeric bounds. */
export function groqSchema(schema: unknown): unknown {
	if (Array.isArray(schema)) return schema.map(groqSchema);
	if (schema === null || typeof schema !== "object") return schema;
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(schema)) {
		if (key === "$schema" || key === "minimum" || key === "maximum") continue;
		out[key] = groqSchema(value);
	}
	return out;
}

/** "Limit 8000, Requested 12345" from Groq's size error, when present. */
export function groqTokenLimit(message: string): { limit: number; requested: number } | null {
	const match = /Limit (\d+), Requested (\d+)/i.exec(message);
	return match ? { limit: Number(match[1]), requested: Number(match[2]) } : null;
}

const GROQ_EFFORT: Record<Effort, "low" | "medium" | "high"> = {
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "high",
	max: "high",
};

interface GroqError {
	status: number;
	message: string;
	/** Seconds until the limit resets, from the retry-after header. */
	retryAfter: number;
	/** Tokens a minute allowed, from the x-ratelimit-limit-tokens header. */
	tokenLimit: number | null;
}

async function groqFetch(
	path: string,
	apiKey: string,
	body?: unknown,
): Promise<{ ok: true; json: unknown } | GroqError> {
	const response = await fetch(`${GROQ_API}${path}`, {
		method: body ? "POST" : "GET",
		headers: { Authorization: `Bearer ${apiKey}`, ...(body ? { "Content-Type": "application/json" } : {}) },
		body: body ? JSON.stringify(body) : undefined,
	});
	const text = await response.text();
	if (response.ok) {
		try {
			return { ok: true, json: JSON.parse(text) };
		} catch {
			return { status: 502, message: "Groq sent a response that is not JSON.", retryAfter: 0, tokenLimit: null };
		}
	}
	let message = text.slice(0, 500);
	try {
		message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message;
	} catch {
		// Not JSON: keep the text.
	}
	const header = (name: string) => Number(response.headers.get(name) ?? "") || 0;
	return {
		status: response.status,
		message,
		retryAfter: header("retry-after"),
		tokenLimit: header("x-ratelimit-limit-tokens") || null,
	};
}

async function groqModels(apiKey: string, requested: string): Promise<string[]> {
	if (requested) return [requested];
	const result = await groqFetch("/models", apiKey);
	if (!("ok" in result)) {
		if (result.status === 401 || result.status === 403) {
			throw new ReviewError("Groq rejected the API key. Check GROQ_API_KEY.");
		}
		throw new ReviewError(`Could not list Groq models (${result.status}): ${result.message}`);
	}
	const ids = ((result.json as { data?: { id: string }[] }).data ?? []).map((m) => m.id);
	const candidates = groqCandidates(ids).slice(0, 2);
	if (candidates.length === 0) {
		throw new ReviewError(`None of ${GROQ_PREFERRED.join(", ")} is available to this Groq key. Set the model.`);
	}
	return candidates;
}

/** Longest wait for a per-minute limit to reset; longer waits mean a daily limit. */
const GROQ_MAX_WAIT_S = 70;
/** Output tokens to reserve at first, and the least worth asking for. */
const GROQ_MAX_OUT = 8192;
const GROQ_MIN_OUT = 2000;
/** Tokens a minute each model allows this key, learned from its errors, so later prompts skip requests that cannot fit. */
const groqLimits = new Map<string, number>();

function groqTooLarge(model: string, prompt: number, limit: number): TooLargeError {
	return new TooLargeError(
		`The prompt is too large for Groq ${model}: about ${prompt} tokens, limit ${limit} a minute.`,
		Math.max(0, limit - GROQ_MIN_OUT - 300) / prompt,
	);
}

async function withGroq<T>(request: Request<T>, options: ProviderOptions): Promise<Generation<T>> {
	const models = await groqModels(options.apiKey, options.model);
	const schema = request.schema ? groqSchema(z.toJSONSchema(request.schema)) : undefined;
	let lastProblem = "";
	for (const model of models) {
		console.log(`Using Groq model ${model}.`);
		const strict = schema !== undefined && groqStrict(model);
		const system =
			schema && !strict
				? `${request.system}\n\nAnswer with one JSON object that matches this JSON schema:\n${JSON.stringify(schema)}`
				: request.system;
		const promptTokens = estimateTokens(system + request.prompt + (strict ? JSON.stringify(schema) : ""));
		let maxOut = Math.min(request.maxTokens, GROQ_MAX_OUT);
		const known = groqLimits.get(model);
		if (known) {
			maxOut = Math.min(maxOut, known - promptTokens - 300);
			if (maxOut < GROQ_MIN_OUT) throw groqTooLarge(model, promptTokens, known);
		}
		let effort = GROQ_EFFORT[options.effort];
		for (let attempt = 0; attempt < 5; attempt++) {
			if (maxOut < 4000) effort = "low";
			const result = await groqFetch("/chat/completions", options.apiKey, {
				model,
				messages: [
					{ role: "system", content: system },
					{ role: "user", content: request.prompt },
				],
				max_completion_tokens: maxOut,
				...(model.startsWith("openai/gpt-oss") ? { reasoning_effort: effort } : {}),
				...(schema
					? {
							response_format: strict
								? { type: "json_schema", json_schema: { name: "review", strict: true, schema } }
								: { type: "json_object" },
						}
					: {}),
			});

			if (!("ok" in result)) {
				const { status, message } = result;
				if (status === 401 || status === 403) throw new ReviewError("Groq rejected the API key. Check GROQ_API_KEY.");
				if (status === 413 || /request too large|context.length|too many tokens/i.test(message)) {
					// Groq counts the reserved answer tokens against the limit too, so shrink that first.
					const size = groqTokenLimit(message);
					const limit = size?.limit ?? result.tokenLimit;
					if (limit) {
						groqLimits.set(model, limit);
						const prompt = size ? size.requested - maxOut : promptTokens;
						const room = limit - prompt - 300;
						// When the numbers say it should already fit, Groq counts differently: keep a wider margin.
						const next = room < maxOut ? room : Math.floor(maxOut * 0.75);
						if (next >= GROQ_MIN_OUT) {
							maxOut = next;
							continue;
						}
						throw groqTooLarge(model, prompt, limit);
					}
					// The limit is unknown: the reservation may still be the problem.
					if (Math.floor(maxOut / 2) >= GROQ_MIN_OUT) {
						maxOut = Math.floor(maxOut / 2);
						continue;
					}
					throw new TooLargeError(`The prompt is too large for Groq ${model}.`);
				}
				if (status === 429) {
					if (result.retryAfter > GROQ_MAX_WAIT_S) {
						throw new ReviewError(
							`Groq's limit for ${model} is used up for now; try again in ${Math.ceil(result.retryAfter / 60)} min. ${message}`,
						);
					}
					const wait = Math.max(5, result.retryAfter || 20);
					lastProblem = `Groq ${model} is over its rate limit.`;
					console.log(`${lastProblem} Retrying in ${wait} s.`);
					await sleep(wait * 1000);
					continue;
				}
				if (status === 400 && /json|schema/i.test(message) && attempt === 0) {
					lastProblem = `Groq ${model} returned an answer that did not match the schema.`;
					continue;
				}
				lastProblem = `Groq ${model} failed (${status}): ${message}`;
				if (status >= 500) {
					await sleep(RETRY_DELAYS_MS[0] ?? 10_000);
					continue;
				}
				break;
			}

			const choice = (result.json as { choices?: { message?: { content?: string }; finish_reason?: string }[] })
				.choices?.[0];
			if (choice?.finish_reason === "length") {
				lastProblem = `Groq ${model}'s answer was cut off at ${maxOut} tokens.`;
				break;
			}
			const text = choice?.message?.content?.trim();
			if (!text) {
				lastProblem = `Groq ${model} returned no answer.`;
				continue;
			}
			if (!request.schema) return { value: text as T, model };
			let json: unknown;
			try {
				json = JSON.parse(text);
			} catch {
				lastProblem = `Groq ${model} returned malformed JSON.`;
				continue;
			}
			const parsed = request.schema.safeParse(json);
			if (parsed.success) return { value: parsed.data, model };
			lastProblem = `Groq ${model}'s answer had the wrong shape.`;
		}
	}
	throw new ReviewError(`${lastProblem} Re-run later.`);
}

/** Forget learned limits; for tests. */
export function resetGroqLimits(): void {
	groqLimits.clear();
}
