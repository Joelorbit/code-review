import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import {
	buildChatPrompt,
	buildPrompt,
	CHAT_SYSTEM_PROMPT,
	type ChatInput,
	type ReviewInput,
	ReviewResult,
	SYSTEM_PROMPT,
} from "./review.js";

export type Provider = "gemini" | "anthropic";

export const DEFAULT_MODEL: Record<Provider, string> = {
	// Empty means: pick the newest stable Flash model the key can use.
	gemini: "",
	anthropic: "claude-opus-5-5",
};

export interface ProviderOptions {
	provider: Provider;
	apiKey: string;
	model: string;
	effort: "low" | "medium" | "high" | "xhigh" | "max";
}

/** A failure the person running the workflow can fix; shown without a stack trace. */
export class ReviewError extends Error {}

export interface Generation<T> {
	value: T;
	/** The model that produced the value, after any automatic choice. */
	model: string;
}

export function generateReview(input: ReviewInput, options: ProviderOptions): Promise<Generation<ReviewResult>> {
	return generate(
		{ system: SYSTEM_PROMPT, prompt: buildPrompt(input), schema: ReviewResult, maxTokens: 32000 },
		options,
	);
}

export function generateAnswer(input: ChatInput, options: ProviderOptions): Promise<Generation<string>> {
	return generate({ system: CHAT_SYSTEM_PROMPT, prompt: buildChatPrompt(input), maxTokens: 8000 }, options);
}

interface Request<T> {
	system: string;
	prompt: string;
	/** Structured output; without it the answer is Markdown text. */
	schema?: z.ZodType<T>;
	maxTokens: number;
}

async function generate<T>(request: Request<T>, options: ProviderOptions): Promise<Generation<T>> {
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

export function pickGeminiModel(names: string[]): string | null {
	return geminiCandidates(names)[0] ?? null;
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
		throw error;
	}
}

function checkStop(reason: string | null): void {
	if (reason === "refusal") throw new ReviewError("The model declined to answer for this change.");
	if (reason === "max_tokens") throw new ReviewError("The answer was cut off at the output limit. Re-run the job.");
}
