import { afterEach, describe, expect, it, vi } from "vitest";
import { isSecretFile } from "../src/diff.js";
import {
	generateAnswer,
	generateReview,
	groqCandidates,
	groqTokenLimit,
	type ProviderOptions,
	plainSchema,
	ReviewError,
	resetGroqLimits,
} from "../src/providers.js";
import { compactChatInput, compactReviewInput, type ReviewInput } from "../src/review.js";

const options: ProviderOptions = { provider: "groq", apiKey: "gsk_test", model: "", effort: "medium" };

const review = {
	summary: "Adds a function.",
	changes: [{ files: ["a.ts"], change: "New function." }],
	diagram: "",
	linked_issues: [],
	effort: 1,
	effort_minutes: 5,
	findings: [],
};

const input: ReviewInput = {
	title: "Add f",
	description: "",
	author: "me",
	diff: "diff --git a/a.ts b/a.ts\n   1 +export const f = 1;",
	files: [{ path: "a.ts", content: "export const f = 1;" }],
	related: [{ path: "b.ts", content: "export const g = 2;" }],
	tree: ["a.ts", "b.ts"],
	issues: [],
	guidelines: [],
	learnings: [],
	previous: [],
};

type Reply = { status: number; body: unknown; headers?: Record<string, string> };

/** Stub fetch: /models lists models; each chat call takes the next reply. Returns the chat request bodies. */
function mockGroq(models: string[], replies: Reply[]): Record<string, unknown>[] {
	const bodies: Record<string, unknown>[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string, init?: RequestInit) => {
			if (url.endsWith("/models")) {
				return new Response(JSON.stringify({ data: models.map((id) => ({ id })) }), { status: 200 });
			}
			bodies.push(JSON.parse(String(init?.body)));
			const reply = replies.shift();
			if (!reply) throw new Error("unexpected request");
			return new Response(JSON.stringify(reply.body), { status: reply.status, headers: reply.headers });
		}),
	);
	return bodies;
}

const ok = (content: string, finish = "stop"): Reply => ({
	status: 200,
	body: { choices: [{ message: { content }, finish_reason: finish }] },
});

afterEach(() => {
	resetGroqLimits();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});
vi.spyOn(console, "log").mockImplementation(() => undefined);

describe("Groq helpers", () => {
	it("prefers gpt-oss-120b, then llama-3.3-70b, then gpt-oss-20b", () => {
		expect(groqCandidates(["openai/gpt-oss-20b", "whisper-large-v3", "llama-3.3-70b-versatile"])).toEqual([
			"llama-3.3-70b-versatile",
			"openai/gpt-oss-20b",
		]);
		expect(groqCandidates(["whisper-large-v3"])).toEqual([]);
	});

	it("strips what strict mode refuses", () => {
		const schema = { $schema: "x", type: "object", properties: { n: { type: "integer", minimum: 0, maximum: 9 } } };
		expect(plainSchema(schema)).toEqual({ type: "object", properties: { n: { type: "integer" } } });
	});

	it("reads the token limit from the size error", () => {
		expect(groqTokenLimit("Request too large ... (TPM): Limit 8000, Requested 12345, please reduce")).toEqual({
			limit: 8000,
			requested: 12345,
		});
		expect(groqTokenLimit("other")).toBeNull();
	});
});

describe("Groq reviews", () => {
	it("uses the best model with a strict schema and the effort", async () => {
		const bodies = mockGroq(["openai/gpt-oss-120b", "llama-3.3-70b-versatile"], [ok(JSON.stringify(review))]);
		const result = await generateReview(input, options);
		expect(result.model).toBe("openai/gpt-oss-120b");
		expect(result.value.summary).toBe("Adds a function.");
		const body = bodies[0] as {
			reasoning_effort: string;
			response_format: { type: string; json_schema: { strict: boolean; schema: object } };
		};
		expect(body.reasoning_effort).toBe("medium");
		expect(body.response_format.type).toBe("json_schema");
		expect(body.response_format.json_schema.strict).toBe(true);
		expect(JSON.stringify(body.response_format.json_schema.schema)).not.toContain("$schema");
	});

	it("uses JSON mode with the schema in the prompt for models without strict outputs", async () => {
		const bodies = mockGroq(["llama-3.3-70b-versatile"], [ok(JSON.stringify(review))]);
		await generateReview(input, options);
		const body = bodies[0] as { response_format: { type: string }; messages: { content: string }[] };
		expect(body.response_format.type).toBe("json_object");
		expect(body.messages[0]?.content).toContain("matches this JSON schema");
		expect(body).not.toHaveProperty("reasoning_effort");
	});

	it("shrinks the answer reservation when only that is over the limit", async () => {
		const tooLarge = {
			status: 413,
			body: {
				error: { message: "Request too large for model on tokens per minute (TPM): Limit 8000, Requested 12000" },
			},
		};
		const bodies = mockGroq(["openai/gpt-oss-120b"], [tooLarge, ok(JSON.stringify(review))]);
		await generateReview(input, options);
		expect(bodies.map((b) => b.max_completion_tokens)).toEqual([8192, 8000 - (12000 - 8192) - 300]);
		expect(bodies[1]?.reasoning_effort).toBe("low");
	});

	it("keeps a wider margin when Groq refuses a request its numbers say fits", async () => {
		const odd = {
			status: 413,
			body: { error: { message: "Request too large: Limit 8000, Requested 7700" } },
		};
		const bodies = mockGroq(["openai/gpt-oss-120b"], [odd, odd, ok(JSON.stringify(review))]);
		const result = await generateReview(input, options);
		expect(bodies.map((b) => b.max_completion_tokens)).toEqual([8192, 6144, 4608]);
		expect(result.model).toBe("openai/gpt-oss-120b");
	});

	it("halves the answer reservation when Groq does not say its limit", async () => {
		const tooLarge = { status: 413, body: { error: { message: "Request too large" } } };
		const bodies = mockGroq(["openai/gpt-oss-120b"], [tooLarge, ok(JSON.stringify(review))]);
		await generateReview(input, options);
		expect(bodies.map((b) => b.max_completion_tokens)).toEqual([8192, 4096]);
	});

	it("reads the limit from the rate-limit header", async () => {
		const tooLarge = {
			status: 413,
			body: { error: { message: "Request too large" } },
			headers: { "x-ratelimit-limit-tokens": "6000" },
		};
		const bodies = mockGroq(["openai/gpt-oss-120b"], [tooLarge, ok(JSON.stringify(review))]);
		await generateReview(input, options);
		const second = bodies[1]?.max_completion_tokens as number;
		expect(second).toBeLessThan(6000);
		expect(second).toBeGreaterThanOrEqual(2000);
	});

	it("skips requests that cannot fit once the limit is known", async () => {
		const huge = { status: 413, body: { error: { message: "Request too large: Limit 8000, Requested 30000" } } };
		const bodies = mockGroq(["openai/gpt-oss-120b"], [huge]);
		const big = { ...input, diff: "x".repeat(40_000) };
		await expect(generateReview(big, options)).rejects.toThrow(/cannot be split further/);
		expect(bodies).toHaveLength(1);
	});

	it("drops context, then says not even a part of the diff fits", async () => {
		const huge = {
			status: 413,
			body: { error: { message: "Request too large: Limit 8000, Requested 90000" } },
		};
		const bodies = mockGroq(["openai/gpt-oss-120b"], [huge, huge, huge]);
		await expect(generateReview(input, options)).rejects.toThrow(/Even a small part of the diff does not fit/);
		const prompts = bodies.map((b) => (b.messages as { content: string }[])[1]?.content ?? "");
		expect(prompts[0]).toContain("related_file");
		expect(prompts[1]).not.toContain("related_file");
		expect(prompts[2]).not.toContain('<file path="a.ts">');
	});

	it("labels a review made with less context", async () => {
		const huge = { status: 413, body: { error: { message: "Request too large: Limit 8000, Requested 90000" } } };
		mockGroq(["openai/gpt-oss-120b"], [huge, ok(JSON.stringify(review))]);
		const result = await generateReview(input, options);
		expect(result.model).toContain("without the file list and imported files");
	});

	it("stops with a clear message when the daily limit is used up", async () => {
		const daily = {
			status: 429,
			body: { error: { message: "Rate limit reached (RPD)" } },
			headers: { "retry-after": "3600" },
		};
		mockGroq(["openai/gpt-oss-120b"], [daily]);
		await expect(generateReview(input, options)).rejects.toThrow(/used up for now; try again in 60 min/);
	});

	it("explains a rejected key", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("{}", { status: 401 })),
		);
		const error = await generateReview(input, options).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ReviewError);
		expect((error as Error).message).toMatch(/GROQ_API_KEY/);
	});

	it("retries once on an answer with the wrong shape", async () => {
		mockGroq(["openai/gpt-oss-120b"], [ok('{"summary": 1}'), ok(JSON.stringify(review))]);
		expect((await generateReview(input, options)).value.effort).toBe(1);
	});

	it("answers questions as text", async () => {
		const bodies = mockGroq(["openai/gpt-oss-120b"], [ok("Because it throws.")]);
		const result = await generateAnswer(
			{
				question: "why?",
				asker: "me",
				title: "t",
				description: "",
				diff: "d",
				guidelines: [],
				previous: [],
				thread: "",
			},
			options,
		);
		expect(result.value).toBe("Because it throws.");
		expect(bodies[0]).not.toHaveProperty("response_format");
	});
});

describe("compaction", () => {
	it("drops the file list and imports, then full files, never the diff", () => {
		const one = compactReviewInput(input, 1);
		expect(one?.tree).toEqual([]);
		expect(one?.related).toEqual([]);
		expect(one?.files).toHaveLength(1);
		const two = compactReviewInput(input, 2);
		expect(two?.files).toEqual([]);
		expect(two?.diff).toBe(input.diff);
		expect(compactReviewInput(input, 3)).toBeNull();
	});

	it("halves a long chat diff and gives up on a short one", () => {
		const chat = {
			question: "q",
			asker: "a",
			title: "t",
			description: "",
			diff: "x".repeat(10000),
			guidelines: [],
			previous: [],
			thread: "",
		};
		expect(compactChatInput(chat, 1)?.diff.startsWith("x".repeat(5000))).toBe(true);
		expect(compactChatInput({ ...chat, diff: "short" }, 1)).toBeNull();
	});
});

describe("isSecretFile", () => {
	it.each([
		[".env", true],
		["app/.env.local", true],
		[".env.production", true],
		[".env.example", false],
		[".env.sample", false],
		["certs/server.pem", true],
		["deploy/id_ed25519", true],
		["config/credentials.json", true],
		[".npmrc", true],
		["src/env.ts", false],
		["src/keys.ts", false],
		["docs/monkey.md", false],
	])("%s -> %s", (path, expected) => {
		expect(isSecretFile(path)).toBe(expected);
	});
});
