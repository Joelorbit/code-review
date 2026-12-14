import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { buildPrompt, type ReviewInput, ReviewResult, SYSTEM_PROMPT } from "./review.js";

export type Provider = "gemini" | "anthropic";

export const DEFAULT_MODEL: Record<Provider, string> = {
	gemini: "gemini-flash-latest",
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

export async function runReview(input: ReviewInput, options: ProviderOptions): Promise<ReviewResult> {
	return options.provider === "gemini" ? reviewWithGemini(input, options) : reviewWithClaude(input, options);
}

async function reviewWithGemini(input: ReviewInput, options: ProviderOptions): Promise<ReviewResult> {
	const ai = new GoogleGenAI({ apiKey: options.apiKey });
	let text: string | undefined;
	try {
		const response = await ai.models.generateContent({
			model: options.model,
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
		if (status === 400 || status === 401 || status === 403) {
			throw new ReviewError(`Gemini rejected the request (${status}). Check GEMINI_API_KEY and the model name.`);
		}
		if (status === 429) throw new ReviewError("Gemini free-tier limit reached. Re-run the job later.");
		throw error;
	}
	if (!text) throw new ReviewError("Gemini returned no review (the response may have been blocked).");
	const parsed = ReviewResult.safeParse(JSON.parse(text));
	if (!parsed.success) throw new ReviewError("Gemini's review did not match the expected format. Re-run the job.");
	return parsed.data;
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
