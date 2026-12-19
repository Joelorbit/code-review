import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import {
	buildChatPrompt,
	buildMergePrompt,
	buildPrompt,
	CHAT_SYSTEM_PROMPT,
	type ChatInput,
	compactChatInput,
	compactReviewInput,
	diffFiles,
	MERGE_SYSTEM_PROMPT,
	MergedSummary,
	mergeReviews,
	type ReviewInput,
	ReviewResult,
	SYSTEM_PROMPT,
	splitDiff,
} from "./review.js";

export const PROVIDERS = [
	"gemini",
	"groq",
	"openrouter",
	"openai",
	"anthropic",
	"deepseek",
	"mistral",
	"xai",
	"cerebras",
	"ollama",
	"openai-compatible",
] as const;
export type Provider = (typeof PROVIDERS)[number];

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export interface ProviderInfo {
	/** Name people know the provider by. */
	label: string;
	/** Environment variable, and repository secret, that holds the key. */
	keyEnv: string;
	/** Where to create a key. */
	keyUrl: string;
	/** False when the provider works without a key, such as a local Ollama. */
	keyRequired: boolean;
	/** What is free, or empty for a paid provider. */
	free: string;
	/** The model used when none is set. */
	defaultModel: string;
	effort: Effort;
	/** Characters of full-file context to send by default. */
	contextChars: number;
}

export const PROVIDER_INFO: Record<Provider, ProviderInfo> = {
	gemini: {
		label: "Gemini",
		keyEnv: "GEMINI_API_KEY",
		keyUrl: "https://aistudio.google.com/apikey",
		keyRequired: true,
		free: "free tier with large limits",
		defaultModel: "the newest Gemini Flash",
		effort: "high",
		contextChars: 200_000,
	},
	groq: {
		label: "Groq",
		keyEnv: "GROQ_API_KEY",
		keyUrl: "https://console.groq.com/keys",
		keyRequired: true,
		free: "free tier, very fast, about 8,000 tokens a minute",
		defaultModel: "openai/gpt-oss-120b",
		effort: "medium",
		// The free tier allows about 8,000 tokens a minute.
		contextChars: 24_000,
	},
	openrouter: {
		label: "OpenRouter",
		keyEnv: "OPENROUTER_API_KEY",
		keyUrl: "https://openrouter.ai/settings/keys",
		keyRequired: true,
		free: "free models, 50 requests a day",
		defaultModel: "the best free model",
		effort: "medium",
		contextChars: 100_000,
	},
	openai: {
		label: "OpenAI",
		keyEnv: "OPENAI_API_KEY",
		keyUrl: "https://platform.openai.com/api-keys",
		keyRequired: true,
		free: "",
		defaultModel: "the newest GPT Sol, such as gpt-6.2-sol",
		effort: "medium",
		contextChars: 200_000,
	},
	anthropic: {
		label: "Claude",
		keyEnv: "ANTHROPIC_API_KEY",
		keyUrl: "https://console.anthropic.com/settings/keys",
		keyRequired: true,
		free: "",
		defaultModel: "claude-opus-5-5",
		effort: "high",
		contextChars: 200_000,
	},
	deepseek: {
		label: "DeepSeek",
		keyEnv: "DEEPSEEK_API_KEY",
		keyUrl: "https://platform.deepseek.com/api_keys",
		keyRequired: true,
		free: "",
		defaultModel: "the newest DeepSeek Pro, such as deepseek-v4-pro",
		effort: "high",
		contextChars: 200_000,
	},
	mistral: {
		label: "Mistral",
		keyEnv: "MISTRAL_API_KEY",
		keyUrl: "https://console.mistral.ai/api-keys",
		keyRequired: true,
		free: "",
		defaultModel: "mistral-large-latest",
		effort: "medium",
		contextChars: 200_000,
	},
	xai: {
		label: "xAI Grok",
		keyEnv: "XAI_API_KEY",
		keyUrl: "https://console.x.ai",
		keyRequired: true,
		free: "",
		defaultModel: "the newest Grok, such as grok-4.7",
		effort: "medium",
		contextChars: 200_000,
	},
	cerebras: {
		label: "Cerebras",
		keyEnv: "CEREBRAS_API_KEY",
		keyUrl: "https://cloud.cerebras.ai",
		keyRequired: true,
		free: "",
		defaultModel: "gpt-oss-120b",
		effort: "medium",
		contextChars: 60_000,
	},
	ollama: {
		label: "Ollama",
		keyEnv: "OLLAMA_API_KEY",
		keyUrl: "https://ollama.com/download",
		keyRequired: false,
		free: "free and private on your own machine",
		defaultModel: "the best installed model",
		effort: "medium",
		contextChars: 24_000,
	},
	"openai-compatible": {
		label: "OpenAI-compatible server",
		keyEnv: "OPENAI_COMPATIBLE_API_KEY",
		keyUrl: "",
		keyRequired: false,
		free: "",
		defaultModel: "the model input",
		effort: "medium",
		contextChars: 60_000,
	},
};

/** Environment variable or repository secret that holds each provider's key. */
export const API_KEY_ENV = Object.fromEntries(PROVIDERS.map((p) => [p, PROVIDER_INFO[p].keyEnv])) as Record<
	Provider,
	string
>;
export const DEFAULT_EFFORT = Object.fromEntries(PROVIDERS.map((p) => [p, PROVIDER_INFO[p].effort])) as Record<
	Provider,
	Effort
>;
export const DEFAULT_CONTEXT_CHARS = Object.fromEntries(
	PROVIDERS.map((p) => [p, PROVIDER_INFO[p].contextChars]),
) as Record<Provider, number>;
/** Empty means: pick automatically from the models the key can use. */
export const DEFAULT_MODEL = Object.fromEntries(
	PROVIDERS.map((p) => [p, p === "anthropic" ? "claude-opus-5-5" : ""]),
) as Record<Provider, string>;

export interface ProviderOptions {
	provider: Provider;
	apiKey: string;
	model: string;
	effort: Effort;
	/** OpenAI-style API to call instead of the provider's own, such as a proxy or an Azure resource. */
	baseUrl?: string;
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
	"Split the pull request, skip generated files with the ignore input, or use a provider with a larger limit, such as Gemini's free tier.";

/** Most requests one review may take when the diff has to be reviewed in parts. */
const MAX_PARTS = 12;

/**
 * Review the change. When the provider refuses the prompt as too large, try
 * again with less surrounding context; when even the diff alone is too large,
 * review it in parts. Every line of the diff is always reviewed.
 */
export async function generateReview(input: ReviewInput, options: ProviderOptions): Promise<Generation<ReviewResult>> {
	let current = input;
	let level = 0;
	for (;;) {
		try {
			const result = await generate(
				{ system: SYSTEM_PROMPT, prompt: buildPrompt(current), schema: ReviewResult, maxTokens: 32000 },
				options,
			);
			if (current === input) return result;
			const note = current.files.length === 0 ? "diff only" : "without the file list and imported files";
			return { ...result, model: `${result.model} (${note}, to fit the provider's limit)` };
		} catch (error) {
			if (!(error instanceof TooLargeError)) throw error;
			// The next level of compaction that makes the prompt shorter; a level with nothing to drop is skipped.
			const size = buildPrompt(current).length;
			let smaller: ReviewInput | null = null;
			for (;;) {
				level += 1;
				const candidate = compactReviewInput(input, level);
				if (!candidate) break;
				if (buildPrompt(candidate).length < size) {
					smaller = candidate;
					break;
				}
			}
			if (smaller) {
				console.log(`${error.message} Retrying with less context.`);
				current = smaller;
				continue;
			}
			console.log(`${error.message} Reviewing the diff in parts.`);
			return reviewInParts(current, options, error.fit);
		}
	}
}

/** The diff-only review, cut into parts that each fit the provider's limit, then merged. */
async function reviewInParts(
	input: ReviewInput,
	options: ProviderOptions,
	fit: number | undefined,
): Promise<Generation<ReviewResult>> {
	const tooLarge = (why: string) => new ReviewError(`${why} ${TOO_LARGE_ADVICE}`);
	// Room for the system prompt, rules, description, issues, and the note about parts.
	const overhead = SYSTEM_PROMPT.length + buildPrompt({ ...input, diff: "" }).length + 800;
	const whole = overhead + input.diff.length;
	const budget =
		fit !== undefined && fit > 0 ? Math.floor(whole * fit * 0.85) - overhead : Math.floor(input.diff.length / 2);
	if (budget < 2000) {
		throw tooLarge("Even a small part of the diff does not fit next to the rules and the pull request description.");
	}
	const queue = splitDiff(input.diff, budget);
	const allFiles = diffFiles(input.diff);
	let total = queue.length;
	const done: Generation<ReviewResult>[] = [];
	while (queue.length > 0) {
		if (total > MAX_PARTS) {
			throw tooLarge(`The diff would need more than ${MAX_PARTS} requests to fit this provider's limit.`);
		}
		const diff = queue.shift() ?? "";
		const index = done.length + 1;
		const mine = new Set(diffFiles(diff));
		const others = allFiles.filter((f) => !mine.has(f)).slice(0, 60);
		console.log(`Reviewing part ${index} of ${total}.`);
		try {
			done.push(
				await generate(
					{
						system: SYSTEM_PROMPT,
						prompt: buildPrompt({ ...input, diff, part: { index, total, others } }),
						schema: ReviewResult,
						maxTokens: 32000,
					},
					options,
				),
			);
		} catch (error) {
			if (!(error instanceof TooLargeError)) throw error;
			const smaller = Math.floor(diff.length * Math.min(0.6, (error.fit ?? 0.5) * 0.85));
			const pieces = smaller >= 2000 ? splitDiff(diff, smaller) : [];
			if (pieces.length < 2) throw tooLarge(`${error.message} This part of the diff cannot be split further.`);
			queue.unshift(...pieces);
			total += pieces.length - 1;
		}
	}
	const merged = mergeReviews(done.map((d) => d.value));
	if (done.length > 1) {
		// One walkthrough for the whole change. If this small request fails, the parts' summaries stay.
		try {
			const { value } = await generate(
				{
					system: MERGE_SYSTEM_PROMPT,
					prompt: buildMergePrompt(
						input.title,
						done.map((d) => d.value),
					),
					schema: MergedSummary,
					maxTokens: 8000,
				},
				options,
			);
			merged.summary = value.summary;
			if (value.linked_issues.length > 0) merged.linked_issues = value.linked_issues;
		} catch (error) {
			console.log(`Kept the parts' own summaries: ${error instanceof Error ? error.message : error}`);
		}
	}
	const model = done[0]?.model ?? options.model;
	return { value: merged, model: `${model} (reviewed in ${done.length} parts to fit the provider's limit)` };
}

export async function generateAnswer(input: ChatInput, options: ProviderOptions): Promise<Generation<string>> {
	let current = input;
	for (let level = 1; ; level++) {
		try {
			return await generate(
				{ system: CHAT_SYSTEM_PROMPT, prompt: buildChatPrompt(current), maxTokens: 16000 },
				options,
			);
		} catch (error) {
			if (!(error instanceof TooLargeError)) throw error;
			const smaller = compactChatInput(current, level, error.fit);
			if (!smaller) throw new ReviewError(`${error.message} ${TOO_LARGE_ADVICE}`);
			console.log(`${error.message} Retrying with a shorter diff.`);
			current = smaller;
		}
	}
}

/** A structured answer for another task, such as writing tests; same providers, same retries. */
export async function generateStructured<T>(
	request: { system: string; prompt: string; schema: z.ZodType<T>; maxTokens: number },
	options: ProviderOptions,
): Promise<Generation<T>> {
	return generate(request, options);
}

interface Request<T> {
	system: string;
	prompt: string;
	/** Structured output; without it the answer is Markdown text. */
	schema?: z.ZodType<T>;
	maxTokens: number;
}

async function generate<T>(request: Request<T>, options: ProviderOptions): Promise<Generation<T>> {
	if (options.provider === "gemini") return withGemini(request, options);
	if (options.provider === "anthropic") return withClaude(request, options);
	return withCompatible(request, options, PRESETS[options.provider]);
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
					? { responseMimeType: "application/json", responseJsonSchema: geminiSchema(z.toJSONSchema(request.schema)) }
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

// ---------------------------------------------------------------- OpenAI-style APIs

/**
 * How the answer is held to the review schema. "strict" and "schema" send a
 * JSON schema (strictly enforced or not), "object" asks for any JSON object
 * with the schema in the prompt, "prompt" puts the schema in the prompt only.
 * A server that refuses one mode is asked again with the next.
 */
type JsonMode = "strict" | "schema" | "object" | "prompt";
const JSON_FALLBACK: Record<JsonMode, JsonMode | null> = {
	strict: "schema",
	schema: "object",
	object: "prompt",
	prompt: null,
};

interface ModelInfo {
	/** Request parameters the model accepts, when the provider lists them. */
	params?: Set<string>;
	/** Longest answer the model gives, in tokens. */
	maxOut?: number;
	context?: number;
}
type Catalog = Map<string, ModelInfo>;

interface Preset {
	baseUrl: string;
	/** Models to try, best first. The catalog is null when the model list could not be read. */
	pick(catalog: Catalog | null): string[];
	json(model: string, info?: ModelInfo): JsonMode;
	tokens: "max_completion_tokens" | "max_tokens";
	/** The reasoning_effort to send, or undefined for models that take none. */
	effort(model: string, effort: Effort, info?: ModelInfo): string | undefined;
	maxOut: number;
	/** Read the model list even when the model is set, for what it supports. */
	alwaysList?: boolean;
	headers?: Record<string, string>;
}

const THREE_LEVELS: Record<Effort, string> = { low: "low", medium: "medium", high: "high", xhigh: "high", max: "high" };
/** DeepSeek takes low, high, or max. */
const DEEPSEEK_LEVELS: Record<Effort, string> = { low: "low", medium: "high", high: "high", xhigh: "max", max: "max" };

/**
 * Models matching a pattern whose groups are version numbers, newest first:
 * "gpt-6.2-sol" before "gpt-6-sol".
 */
export function newestModels(ids: Iterable<string>, pattern: RegExp): string[] {
	const version = (id: string) => (pattern.exec(id)?.slice(1) ?? []).map((n) => Number(n ?? 0));
	return [...new Set(ids)]
		.filter((id) => pattern.test(id))
		.sort((a, b) => {
			const va = version(a);
			const vb = version(b);
			for (let i = 0; i < Math.max(va.length, vb.length); i++) {
				const difference = (vb[i] ?? 0) - (va[i] ?? 0);
				if (difference !== 0) return difference;
			}
			return a.localeCompare(b);
		});
}

/** Production models, best reviewer first. */
const GROQ_PREFERRED = ["openai/gpt-oss-120b", "llama-3.3-70b-versatile", "openai/gpt-oss-20b"];

/** The preferred Groq models the key can use, best first. */
export function groqCandidates(available: string[]): string[] {
	const ids = new Set(available);
	return GROQ_PREFERRED.filter((id) => ids.has(id));
}

const OPEN_MODEL_FAMILIES = [/glm/, /deepseek/, /qwen/, /gpt-oss/, /kimi/, /nemotron.*(ultra|super)/, /llama/, /gemma/];

/** Parameter count in billions from a model id such as "qwen3-32b", or null when the id does not say. */
function billions(id: string): number | null {
	const match = /(\d+(?:\.\d+)?)b\b/i.exec(id);
	return match ? Number(match[1]) : null;
}

function familyRank(id: string): number {
	const index = OPEN_MODEL_FAMILIES.findIndex((family) => family.test(id));
	return index === -1 ? OPEN_MODEL_FAMILIES.length : index;
}

/**
 * OpenRouter's free models good enough to review code, best first: ones that
 * follow a JSON schema, from strong open families, with long context. Small
 * models are left out. The second choice is from another family, so one
 * outage does not take out both.
 */
export function openRouterCandidates(catalog: Catalog): string[] {
	const usable = [...catalog.entries()].filter(([id, info]) => {
		const size = billions(id);
		const json = info.params?.has("structured_outputs") || info.params?.has("response_format");
		return id.endsWith(":free") && (size === null || size >= 20) && json;
	});
	usable.sort(([a, ia], [b, ib]) => {
		const strictA = ia.params?.has("structured_outputs") ? 0 : 1;
		const strictB = ib.params?.has("structured_outputs") ? 0 : 1;
		return strictA - strictB || familyRank(a) - familyRank(b) || (ib.context ?? 0) - (ia.context ?? 0);
	});
	const first = usable[0]?.[0];
	if (!first) return [];
	const second = usable.find(([id]) => familyRank(id) !== familyRank(first))?.[0];
	return second ? [first, second] : [first];
}

const LOCAL_FAMILIES = [/coder/, /gpt-oss/, /qwen3/, /deepseek/, /devstral|codestral/, /llama/, /gemma/, /mistral/];

/** Installed Ollama models, best reviewer first. */
export function ollamaCandidates(ids: string[]): string[] {
	const rank = (id: string) => {
		const index = LOCAL_FAMILIES.findIndex((family) => family.test(id));
		return index === -1 ? LOCAL_FAMILIES.length : index;
	};
	return [...ids].sort((a, b) => rank(a) - rank(b) || (billions(b) ?? 0) - (billions(a) ?? 0)).slice(0, 2);
}

export function ollamaBase(): string {
	const host = process.env.OLLAMA_HOST?.trim();
	if (!host) return "http://localhost:11434/v1";
	const url = /^https?:\/\//.test(host) ? host : `http://${host}`;
	return `${url.replace(/\/+$/, "")}/v1`;
}

const PRESETS: Record<Exclude<Provider, "gemini" | "anthropic">, Preset> = {
	groq: {
		baseUrl: process.env.GROQ_BASE_URL ?? "https://api.groq.com/openai/v1",
		pick: (catalog) => (catalog ? groqCandidates([...catalog.keys()]).slice(0, 2) : GROQ_PREFERRED.slice(0, 1)),
		json: (model) => (/^openai\/gpt-oss-/.test(model) || model.startsWith("qwen/") ? "strict" : "object"),
		tokens: "max_completion_tokens",
		effort: (model, effort) => (model.startsWith("openai/gpt-oss") ? THREE_LEVELS[effort] : undefined),
		maxOut: 8192,
	},
	openai: {
		baseUrl: "https://api.openai.com/v1",
		pick: (catalog) => {
			const ids = catalog ? [...catalog.keys()] : [];
			const sol = newestModels(ids, /^gpt-(\d+)(?:\.(\d+))?-sol$/)[0];
			const terra = newestModels(ids, /^gpt-(\d+)(?:\.(\d+))?-terra$/)[0];
			const list = [sol, terra].filter((id): id is string => Boolean(id));
			return list.length > 0 ? list : ["gpt-6.2-sol"];
		},
		json: () => "strict",
		tokens: "max_completion_tokens",
		effort: (model, effort) => (/^(gpt-([5-9]|\d\d)|o\d)/.test(model) ? effort : undefined),
		maxOut: 32000,
	},
	openrouter: {
		baseUrl: "https://openrouter.ai/api/v1",
		pick: (catalog) => (catalog ? openRouterCandidates(catalog) : ["z-ai/glm-5.3:free"]),
		json: (_model, info) =>
			!info?.params
				? "schema"
				: info.params.has("structured_outputs")
					? "strict"
					: info.params.has("response_format")
						? "object"
						: "prompt",
		tokens: "max_tokens",
		effort: (_model, effort, info) => (info?.params?.has("reasoning_effort") ? THREE_LEVELS[effort] : undefined),
		maxOut: 16000,
		alwaysList: true,
		// OpenRouter lists apps by these headers; they carry no user data.
		headers: { "HTTP-Referer": "https://github.com/Joelorbit/code-review", "X-OpenRouter-Title": "code-review" },
	},
	deepseek: {
		baseUrl: "https://api.deepseek.com",
		pick: (catalog) => {
			if (!catalog) return ["deepseek-v4-pro", "deepseek-flash"];
			const ids = [...catalog.keys()];
			const pro = newestModels(ids, /^deepseek-v(\d+)(?:\.(\d+))?-pro$/)[0];
			const list = [pro, ids.includes("deepseek-flash") ? "deepseek-flash" : undefined].filter((id): id is string =>
				Boolean(id),
			);
			return list.length > 0 ? list : ["deepseek-v4-pro", "deepseek-flash"];
		},
		json: () => "object",
		tokens: "max_tokens",
		effort: (_model, effort) => DEEPSEEK_LEVELS[effort],
		maxOut: 32000,
	},
	mistral: {
		baseUrl: "https://api.mistral.ai/v1",
		pick: (catalog) =>
			catalog?.has("mistral-medium-latest")
				? ["mistral-large-latest", "mistral-medium-latest"]
				: ["mistral-large-latest"],
		json: () => "strict",
		tokens: "max_tokens",
		effort: () => undefined,
		maxOut: 16000,
	},
	xai: {
		baseUrl: "https://api.x.ai/v1",
		pick: (catalog) => {
			const list = catalog ? newestModels(catalog.keys(), /^grok-(\d+)(?:\.(\d+))?$/).slice(0, 2) : [];
			return list.length > 0 ? list : ["grok-4.7"];
		},
		json: () => "strict",
		tokens: "max_completion_tokens",
		effort: () => undefined,
		maxOut: 32000,
	},
	cerebras: {
		baseUrl: "https://api.cerebras.ai/v1",
		pick: (catalog) => {
			const preferred = ["gpt-oss-120b", "qwen-3.8-27b"];
			const usable = catalog && catalog.size > 0 ? preferred.filter((id) => catalog.has(id)) : preferred;
			return usable.length > 0 ? usable : preferred;
		},
		json: () => "strict",
		tokens: "max_completion_tokens",
		effort: (model, effort) => (/gpt-oss|qwen/.test(model) ? THREE_LEVELS[effort] : undefined),
		maxOut: 16000,
	},
	ollama: {
		baseUrl: ollamaBase(),
		pick: (catalog) => {
			if (!catalog) throw new ReviewError(`Could not reach Ollama at ${ollamaBase()}. Start it, or set OLLAMA_HOST.`);
			const list = ollamaCandidates([...catalog.keys()]);
			if (list.length === 0) throw new ReviewError("No Ollama model is installed. Run: ollama pull gpt-oss:20b");
			return list;
		},
		json: () => "schema",
		tokens: "max_tokens",
		effort: () => undefined,
		maxOut: 8192,
	},
	"openai-compatible": {
		baseUrl: "",
		pick: (catalog) => {
			const first = catalog ? [...catalog.keys()][0] : undefined;
			if (!first) throw new ReviewError("Set the model input: this server has no default model.");
			return [first];
		},
		json: () => "strict",
		tokens: "max_completion_tokens",
		effort: () => undefined,
		maxOut: 16000,
	},
};

/** A copy of a JSON Schema without the given keywords, at every depth. */
function withoutKeywords(schema: unknown, drop: Set<string>): unknown {
	if (Array.isArray(schema)) return schema.map((item) => withoutKeywords(item, drop));
	if (schema === null || typeof schema !== "object") return schema;
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(schema)) {
		// "properties" maps field names to schemas, so its keys are names, never keywords.
		if (drop.has(key)) continue;
		out[key] =
			key === "properties" && value && typeof value === "object"
				? Object.fromEntries(Object.entries(value).map(([name, field]) => [name, withoutKeywords(field, drop)]))
				: withoutKeywords(value, drop);
	}
	return out;
}

const STRICT_DROPS = new Set(["$schema", "minimum", "maximum", "default"]);
const GEMINI_DROPS = new Set(["default"]);

/** Strict schemas take plain JSON Schema: no $schema key, no numeric bounds, and no defaults. */
export function plainSchema(schema: unknown): unknown {
	return withoutKeywords(schema, STRICT_DROPS);
}

/** Gemini's schema subset, without defaults: the fields stay required, and parsing fills them when a model leaves them out. */
function geminiSchema(schema: unknown): unknown {
	return withoutKeywords(schema, GEMINI_DROPS);
}
/** Kept for the tests and older callers. */
export const groqSchema = plainSchema;

/** "Limit 8000, Requested 12345" from a per-minute size error, when present. */
export function groqTokenLimit(message: string): { limit: number; requested: number } | null {
	const match = /Limit (\d+), Requested (\d+)/i.exec(message);
	return match ? { limit: Number(match[1]), requested: Number(match[2]) } : null;
}

/** "maximum context length is 128000 tokens ... 130000 tokens" from a context error, when present. */
export function contextLimit(message: string): { limit: number; requested: number } | null {
	const match = /maximum context length is (\d+) tokens[\s\S]*?(\d+) tokens/i.exec(message);
	return match ? { limit: Number(match[1]), requested: Number(match[2]) } : null;
}

/** The JSON object in a model's answer, without code fences or a reasoning preamble. */
export function extractJson(text: string): unknown {
	const cleaned = text
		.replace(/<think>[\s\S]*?<\/think>/g, "")
		.trim()
		.replace(/^```(?:json)?\s*/i, "")
		.replace(/```\s*$/, "")
		.trim();
	try {
		return JSON.parse(cleaned);
	} catch (error) {
		const start = cleaned.indexOf("{");
		const end = cleaned.lastIndexOf("}");
		if (start === -1 || end <= start) throw error;
		return JSON.parse(cleaned.slice(start, end + 1));
	}
}

interface Endpoint {
	base: string;
	label: string;
	keyEnv: string;
	headers: Record<string, string>;
}

interface HttpProblem {
	status: number;
	message: string;
	/** Seconds until the limit resets, from the retry-after header. */
	retryAfter: number;
	/** Tokens a minute allowed, from the x-ratelimit-limit-tokens header. */
	tokenLimit: number | null;
}

function endpointFor(options: ProviderOptions, preset: Preset): Endpoint {
	const info = PROVIDER_INFO[options.provider];
	const base = (options.baseUrl || preset.baseUrl).replace(/\/+$/, "");
	if (!base) throw new ReviewError(`Set base-url to the server's OpenAI-style API, such as https://host/v1.`);
	const headers: Record<string, string> = { ...preset.headers };
	if (options.apiKey) {
		headers.Authorization = `Bearer ${options.apiKey}`;
		// Azure OpenAI takes the key in its own header.
		if (
			/\.(openai\.azure\.com|cognitiveservices\.azure\.com|services\.ai\.azure\.com)$/i.test(new URL(base).hostname)
		) {
			headers["api-key"] = options.apiKey;
		}
	}
	return { base, label: info.label, keyEnv: info.keyEnv, headers };
}

async function call(
	endpoint: Endpoint,
	path: string,
	body?: unknown,
): Promise<{ ok: true; json: unknown } | HttpProblem> {
	let response: Response;
	try {
		response = await fetch(`${endpoint.base}${path}`, {
			method: body ? "POST" : "GET",
			headers: { ...endpoint.headers, ...(body ? { "Content-Type": "application/json" } : {}) },
			body: body ? JSON.stringify(body) : undefined,
			signal: AbortSignal.timeout(10 * 60_000),
		});
	} catch (error) {
		const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
		const reason = cause instanceof Error ? cause.message : String(cause);
		return { status: 0, message: `could not connect to ${endpoint.base}: ${reason}`, retryAfter: 0, tokenLimit: null };
	}
	const text = await response.text();
	if (response.ok) {
		try {
			return { ok: true, json: JSON.parse(text) };
		} catch {
			return { status: 502, message: "the response is not JSON", retryAfter: 0, tokenLimit: null };
		}
	}
	let message = text.slice(0, 500);
	try {
		const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string; detail?: unknown };
		const detail = typeof parsed.detail === "string" ? parsed.detail : undefined;
		message =
			(typeof parsed.error === "string" ? parsed.error : parsed.error?.message) ?? parsed.message ?? detail ?? message;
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

function parseCatalog(json: unknown): Catalog {
	const catalog: Catalog = new Map();
	const data = (json as { data?: unknown }).data;
	if (!Array.isArray(data)) return catalog;
	for (const entry of data as {
		id?: string;
		supported_parameters?: string[];
		context_length?: number;
		top_provider?: { max_completion_tokens?: number | null };
	}[]) {
		if (!entry.id) continue;
		catalog.set(entry.id, {
			params: entry.supported_parameters ? new Set(entry.supported_parameters) : undefined,
			maxOut: entry.top_provider?.max_completion_tokens ?? undefined,
			context: entry.context_length,
		});
	}
	return catalog;
}

function keyProblem(endpoint: Endpoint, problem: HttpProblem): ReviewError {
	return new ReviewError(
		`${endpoint.label} rejected the API key (${problem.status}): ${problem.message} Check ${endpoint.keyEnv}.`,
	);
}

/** The models the key can use, or null when the list cannot be read. A rejected key stops here. */
async function listModels(endpoint: Endpoint): Promise<Catalog | null> {
	const result = await call(endpoint, "/models");
	if ("ok" in result) return parseCatalog(result.json);
	if (result.status === 401 || result.status === 403) throw keyProblem(endpoint, result);
	return null;
}

/** Longest wait for a per-minute limit to reset; longer waits mean a daily limit. */
const MAX_WAIT_S = 70;
/** The fewest answer tokens worth asking for. */
const MIN_OUT = 2000;
/** Tokens a minute each model allows this key, learned from its errors, so later prompts skip requests that cannot fit. */
const learnedLimits = new Map<string, number>();

/** Forget learned limits; for tests. */
export function resetGroqLimits(): void {
	learnedLimits.clear();
}

function perMinuteTooLarge(endpoint: Endpoint, model: string, prompt: number, limit: number): TooLargeError {
	return new TooLargeError(
		`The prompt is too large for ${endpoint.label} ${model}: about ${prompt} tokens, limit ${limit} a minute.`,
		Math.max(0, limit - MIN_OUT - 300) / prompt,
	);
}

const TOO_LARGE =
	/request too large|context.length|context window|maximum context|too many tokens|prompt is too long|input is too long|reduce the length|tokens? exceed/i;
const QUOTA =
	/insufficient_quota|exceeded your current quota|billing|out of credits|insufficient credits|credit balance/i;

async function withCompatible<T>(
	request: Request<T>,
	options: ProviderOptions,
	preset: Preset,
): Promise<Generation<T>> {
	const endpoint = endpointFor(options, preset);
	const catalog = !options.model || preset.alwaysList ? await listModels(endpoint) : null;
	const models = options.model ? [options.model] : preset.pick(catalog);
	if (models.length === 0) throw new ReviewError(`${endpoint.label} has no model to use. Set the model input.`);
	const schema = request.schema ? plainSchema(z.toJSONSchema(request.schema)) : undefined;
	let lastProblem = "";

	for (const model of models) {
		console.log(`Using ${endpoint.label} model ${model}.`);
		const info = catalog?.get(model);
		let json: JsonMode | null = schema ? preset.json(model, info) : null;
		let tokens = preset.tokens;
		let effort = preset.effort(model, options.effort, info);
		let maxOut = Math.min(request.maxTokens, preset.maxOut, info?.maxOut ?? Number.POSITIVE_INFINITY);
		const limitKey = `${endpoint.base} ${model}`;
		const promptTokens = estimateTokens(request.system + request.prompt + (schema ? JSON.stringify(schema) : ""));
		const known = learnedLimits.get(limitKey);
		if (known) {
			maxOut = Math.min(maxOut, known - promptTokens - 300);
			if (maxOut < MIN_OUT) throw perMinuteTooLarge(endpoint, model, promptTokens, known);
		}
		let shortened = false;
		// A bad answer is retried once and a server error twice; then the next model gets a turn.
		let badAnswers = 0;
		let serverRetries = 0;
		let rateWaits = 0;
		const retryAnswer = (problem: string) => {
			lastProblem = problem;
			badAnswers += 1;
			return badAnswers <= 1;
		};

		for (let attempt = 0; attempt < 8; attempt++) {
			if (maxOut < 4000 && effort) effort = "low";
			const inPrompt = schema && (json === "object" || json === "prompt");
			const system = inPrompt
				? `${request.system}\n\nAnswer with one JSON object that matches this JSON schema:\n${JSON.stringify(schema)}`
				: request.system;
			const result = await call(endpoint, "/chat/completions", {
				model,
				messages: [
					{ role: "system", content: system },
					{ role: "user", content: request.prompt },
				],
				[tokens]: maxOut,
				...(effort ? { reasoning_effort: effort } : {}),
				...(json === "strict" || json === "schema"
					? {
							response_format: {
								type: "json_schema",
								json_schema: { name: "review", strict: json === "strict", schema },
							},
						}
					: json === "object"
						? { response_format: { type: "json_object" } }
						: {}),
			});

			if (!("ok" in result)) {
				const { status, message } = result;
				if (status === 401 || status === 403) throw keyProblem(endpoint, result);
				if (status === 402 || QUOTA.test(message)) {
					throw new ReviewError(`${endpoint.label} says the account is out of credit or quota: ${message}`);
				}
				const perMinute =
					status === 413 || (status === 429 && /request too large|tokens per minute|TPM/i.test(message));
				if (perMinute) {
					// Per-minute limits count the reserved answer tokens too, so shrink that first.
					const size = groqTokenLimit(message);
					const limit = size?.limit ?? result.tokenLimit;
					if (limit) {
						learnedLimits.set(limitKey, limit);
						const prompt = size ? size.requested - maxOut : promptTokens;
						const room = limit - prompt - 300;
						// When the numbers say it should already fit, the server counts differently: keep a wider margin.
						const next = room < maxOut ? room : Math.floor(maxOut * 0.75);
						if (next >= MIN_OUT) {
							maxOut = next;
							continue;
						}
						throw perMinuteTooLarge(endpoint, model, prompt, limit);
					}
					// The limit is unknown: the reservation may still be the problem.
					if (Math.floor(maxOut / 2) >= MIN_OUT) {
						maxOut = Math.floor(maxOut / 2);
						continue;
					}
					throw new TooLargeError(`The prompt is too large for ${endpoint.label} ${model}.`);
				}
				if ((status === 400 || status === 422) && TOO_LARGE.test(message)) {
					const size = contextLimit(message);
					if (size) {
						// The reserved answer counts against the context too: shrink it before the prompt.
						const prompt = size.requested > maxOut ? size.requested - maxOut : size.requested;
						const room = size.limit - prompt - 300;
						if (room < maxOut && room >= MIN_OUT) {
							maxOut = room;
							continue;
						}
						throw new TooLargeError(
							`The prompt is too large for ${endpoint.label} ${model}: about ${prompt} tokens, context ${size.limit}.`,
							Math.max(0, size.limit - MIN_OUT - 300) / prompt,
						);
					}
					throw new TooLargeError(`The prompt is too large for ${endpoint.label} ${model}.`);
				}
				if (status === 429) {
					if (result.retryAfter > MAX_WAIT_S) {
						throw new ReviewError(
							`${endpoint.label}'s limit for ${model} is used up for now; try again in ${Math.ceil(result.retryAfter / 60)} min. ${message}`,
						);
					}
					const wait = Math.max(5, result.retryAfter || 20);
					lastProblem = `${endpoint.label} ${model} is over its rate limit.`;
					// Three waits, then the next model gets a turn.
					if (rateWaits >= 3) break;
					rateWaits += 1;
					console.log(`${lastProblem} Retrying in ${wait} s.`);
					await sleep(wait * 1000);
					continue;
				}
				if (status === 400 || status === 422) {
					// Servers differ in what they accept: drop or swap what this one refused.
					if (
						json &&
						JSON_FALLBACK[json] &&
						/response_format|json_schema|json schema|structured|strict/i.test(message)
					) {
						json = JSON_FALLBACK[json];
						continue;
					}
					if (effort && /reasoning/i.test(message)) {
						effort = undefined;
						continue;
					}
					if (/max_completion_tokens/.test(message) && tokens === "max_completion_tokens") {
						tokens = "max_tokens";
						continue;
					}
					if (/max_tokens|max_completion_tokens|maximum output/i.test(message) && maxOut / 2 >= MIN_OUT) {
						maxOut = Math.floor(maxOut / 2);
						continue;
					}
					if (
						/json|schema/i.test(message) &&
						retryAnswer(`${endpoint.label} ${model} returned an answer that did not match the schema.`)
					) {
						continue;
					}
				}
				lastProblem = `${endpoint.label} ${model} failed (${status}): ${message}`;
				if (status === 0 || status >= 500) {
					if (serverRetries >= RETRY_DELAYS_MS.length) break;
					const delay = RETRY_DELAYS_MS[serverRetries] ?? 30_000;
					serverRetries += 1;
					console.log(`${lastProblem} Retrying in ${delay / 1000} s.`);
					await sleep(delay);
					continue;
				}
				break;
			}

			const choice = (
				result.json as {
					choices?: { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }[];
				}
			).choices?.[0];
			if (choice?.message?.refusal) {
				throw new ReviewError(`${endpoint.label} ${model} declined to answer: ${choice.message.refusal}`);
			}
			if (choice?.finish_reason === "length") {
				lastProblem = `${endpoint.label} ${model}'s answer was cut off at ${maxOut} tokens.`;
				// Reasoning may have used the room; think less and try once more.
				if (effort && effort !== "low" && !shortened) {
					effort = "low";
					shortened = true;
					continue;
				}
				break;
			}
			const text = choice?.message?.content?.trim();
			if (!text) {
				if (retryAnswer(`${endpoint.label} ${model} returned no answer.`)) continue;
				break;
			}
			if (!request.schema) return { value: text.replace(/<think>[\s\S]*?<\/think>/g, "").trim() as T, model };
			let parsedJson: unknown;
			try {
				parsedJson = extractJson(text);
			} catch {
				if (retryAnswer(`${endpoint.label} ${model} returned malformed JSON.`)) continue;
				break;
			}
			const parsed = request.schema.safeParse(parsedJson);
			if (parsed.success) return { value: parsed.data, model };
			if (!retryAnswer(`${endpoint.label} ${model}'s answer had the wrong shape.`)) break;
		}
	}
	throw new ReviewError(`${lastProblem} Re-run later.`);
}
