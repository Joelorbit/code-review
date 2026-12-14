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
export function pickGeminiModel(names: string[]): string | null {
	const bare = names.map((n) => n.replace(/^models\//, ""));
	const version = (n: string) => Number(/^gemini-(\d+(?:\.\d+)?)/.exec(n)?.[1] ?? 0);
	const newest = (list: string[]) => [...list].sort((a, b) => version(b) - version(a))[0] ?? null;
	return (
		newest(bare.filter((n) => /^gemini-\d+(\.\d+)?-flash$/.test(n))) ??
		newest(bare.filter((n) => /^gemini-\d+(\.\d+)?-flash/.test(n) && !/(image|audio|tts|live|lite)/.test(n)))
	);
}

async function resolveGeminiModel(ai: GoogleGenAI, requested: string): Promise<string> {
	if (requested) return requested;
	const names: string[] = [];
	for await (const model of await ai.models.list({ config: { pageSize: 100 } })) {
		if (model.name && (model.supportedActions ?? []).includes("generateContent")) names.push(model.name);
	}
	const picked = pickGeminiModel(names);
	if (!picked) throw new ReviewError("No Gemini Flash model is available for this API key. Set the model input.");
	console.log(`Using Gemini model ${picked}.`);
	return picked;
}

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
	const model = await resolveGeminiModel(ai, options.model);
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
		if (status === 400 || status === 401 || status === 403 || status === 404) {
			throw new ReviewError(`Gemini rejected the request (${status}). Check GEMINI_API_KEY and the model name.`);
		}
		if (status === 429) throw new ReviewError("Gemini free-tier limit reached. Re-run the job later.");
		throw error;
	}
	if (!text) throw new ReviewError("Gemini returned no review (the response may have been blocked).");
	const parsed = ReviewResult.safeParse(JSON.parse(text));
	if (!parsed.success) throw new ReviewError("Gemini's review did not match the expected format. Re-run the job.");
	return { review: parsed.data, model };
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
