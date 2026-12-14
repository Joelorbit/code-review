import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { buildPrompt, type ReviewInput, ReviewResult, SYSTEM_PROMPT } from "./review.js";

export type Provider = "gemini" | "anthropic";

export const DEFAULT_MODEL: Record<Provider, string> = {
	// Empty means: pick the newest stable Flash model the key can use.
	gemini: "",
	anthropic: "claude-opus-5-5",
};

/**
 * Choose the newest stable "gemini-X-flash" model from a model list, falling
 * back to the newest Flash variant of any kind. Names may carry "models/".
 */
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
	for await (const model of await ai.models.list({ config: { pageSize: 100 } })) {
		if (model.name && (model.supportedActions ?? []).includes("generateContent")) names.push(model.name);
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

export interface ProviderOptions {
	provider: Provider;
	apiKey: string;
	model: string;
	effort: "low" | "medium" | "high" | "xhigh" | "max";
}

/** A failure the person running the workflow can fix; shown without a stack trace. */
export class ReviewError extends Error {}

export interface ReviewOutcome {
	review: ReviewResult;
	/** The model that wrote the review, after any automatic choice. */
	model: string;
}

export async function runReview(input: ReviewInput, options: ProviderOptions): Promise<ReviewOutcome> {
	if (options.provider === "gemini") return reviewWithGemini(input, options);
	return { review: await reviewWithClaude(input, options), model: options.model };
}

async function reviewWithGemini(input: ReviewInput, options: ProviderOptions): Promise<ReviewOutcome> {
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
			const result = await askGemini(ai, model, input);
			if (result.ok) return { review: result.review, model };
			lastProblem = result.problem;
			if (!result.retry) break;
		}
	}
	throw new ReviewError(`${lastProblem} Re-run the job later.`);
}

type GeminiAttempt = { ok: true; review: ReviewResult } | { ok: false; problem: string; retry: boolean };

async function askGemini(ai: GoogleGenAI, model: string, input: ReviewInput): Promise<GeminiAttempt> {
	let text: string | undefined;
	try {
		const response = await ai.models.generateContent({
			model,
			contents: buildPrompt(input),
			config: {
				systemInstruction: SYSTEM_PROMPT,
				responseMimeType: "application/json",
				responseJsonSchema: z.toJSONSchema(ReviewResult),
				maxOutputTokens: 32000,
			},
		});
		text = response.text;
	} catch (error) {
		const status = (error as { status?: number }).status;
		if (status === 401 || status === 403) {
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
	if (!text) return { ok: false, problem: `Gemini ${model} returned no review.`, retry: true };
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		return { ok: false, problem: `Gemini ${model} returned malformed JSON.`, retry: true };
	}
	const parsed = ReviewResult.safeParse(json);
	if (!parsed.success) return { ok: false, problem: `Gemini ${model}'s review had the wrong shape.`, retry: true };
	return { ok: true, review: parsed.data };
}

async function reviewWithClaude(input: ReviewInput, options: ProviderOptions): Promise<ReviewResult> {
	const client = new Anthropic({ apiKey: options.apiKey });
	try {
		const response = await client.beta.messages.parse({
			model: options.model,
			max_tokens: 32000,
			// If the model declines, the API retries on a fallback model in the same call.
			betas: ["server-side-fallback-2026-07-01"],
			fallbacks: "default",
			system: SYSTEM_PROMPT,
			output_config: { effort: options.effort, format: betaZodOutputFormat(ReviewResult) },
			messages: [{ role: "user", content: buildPrompt(input) }],
		});
		if (response.stop_reason === "refusal") throw new ReviewError("The model declined to review this change.");
		if (response.stop_reason === "max_tokens" || !response.parsed_output) {
			throw new ReviewError(`Review output was incomplete (stop reason: ${response.stop_reason}). Re-run the job.`);
		}
		return response.parsed_output;
	} catch (error) {
		if (error instanceof Anthropic.AuthenticationError) throw new ReviewError("The Anthropic API key was rejected.");
		if (error instanceof Anthropic.RateLimitError) throw new ReviewError("Anthropic rate limit reached. Re-run later.");
		throw error;
	}
}
