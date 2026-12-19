import { afterEach, describe, expect, it, vi } from "vitest";
import {
	extractJson,
	generateReview,
	newestModels,
	ollamaBase,
	ollamaCandidates,
	openRouterCandidates,
	PROVIDER_INFO,
	PROVIDERS,
	type ProviderOptions,
	ReviewError,
	resetGroqLimits,
} from "../src/providers.js";
import type { ReviewInput } from "../src/review.js";

const review = {
	summary: "Adds a function.",
	changes: [{ files: ["a.ts"], change: "New function." }],
	diagram: "",
	linked_issues: [],
	effort: 1,
	effort_minutes: 5,
	findings: [],
	fixed: [],
};

const input: ReviewInput = {
	title: "Add f",
	description: "",
	author: "me",
	diff: "diff --git a/a.ts b/a.ts\n   1 +export const f = 1;",
	files: [],
	related: [],
	tree: [],
	issues: [],
	guidelines: [],
	learnings: [],
	previous: [],
};

type Reply = { status: number; body: unknown; headers?: Record<string, string> };
type Body = Record<string, unknown> & { messages: { role: string; content: string }[] };
interface Sent {
	url: string;
	headers: Record<string, string>;
	body: Body;
}

/**
 * Stub fetch. GET /models returns the models (null fails it); each chat call
 * takes the next reply, or computes it from the request. An unplanned
 * request gets a 418, which fails fast instead of being retried.
 */
function mockApi(models: (string | Record<string, unknown>)[] | null, replies: (Reply | ((b: Body) => Reply))[]) {
	const sent: Sent[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string, init?: RequestInit) => {
			if (url.endsWith("/models")) {
				if (models === null) return new Response("{}", { status: 500 });
				const data = models.map((m) => (typeof m === "string" ? { id: m } : m));
				return new Response(JSON.stringify({ data }), { status: 200 });
			}
			const body = JSON.parse(String(init?.body)) as Body;
			sent.push({ url, headers: { ...(init?.headers as Record<string, string>) }, body });
			const next = replies.shift();
			const reply = !next
				? { status: 418, body: { error: { message: "unexpected request" } } }
				: typeof next === "function"
					? next(body)
					: next;
			return new Response(JSON.stringify(reply.body), { status: reply.status, headers: reply.headers });
		}),
	);
	return sent;
}

const ok = (content: string, finish = "stop"): Reply => ({
	status: 200,
	body: { choices: [{ message: { content }, finish_reason: finish }] },
});
const answer = ok(JSON.stringify(review));
const options = (provider: ProviderOptions["provider"], over: Partial<ProviderOptions> = {}): ProviderOptions => ({
	provider,
	apiKey: "test-key",
	model: "",
	effort: "medium",
	...over,
});

afterEach(() => {
	resetGroqLimits();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});
vi.spyOn(console, "log").mockImplementation(() => undefined);

describe("provider list", () => {
	it("names a key, a key page, and a label for every provider", () => {
		for (const provider of PROVIDERS) {
			const info = PROVIDER_INFO[provider];
			expect(info.label, provider).not.toBe("");
			expect(info.keyEnv, provider).toMatch(/^[A-Z_]+$/);
			if (info.keyRequired) expect(info.keyUrl, provider).toMatch(/^https:\/\//);
		}
	});
});

describe("OpenAI", () => {
	it("picks the newest Sol model and sends a strict schema, the effort, and the key", async () => {
		const sent = mockApi(["gpt-6-sol", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.3-astra", "whisper-2"], [answer]);
		const result = await generateReview(input, options("openai"));
		expect(result.model).toBe("gpt-6.2-sol");
		const [first] = sent;
		expect(first?.url).toBe("https://api.openai.com/v1/chat/completions");
		expect(first?.headers.Authorization).toBe("Bearer test-key");
		expect(first?.body).toMatchObject({
			model: "gpt-6.2-sol",
			reasoning_effort: "medium",
			response_format: { type: "json_schema", json_schema: { strict: true } },
		});
		expect(first?.body).toHaveProperty("max_completion_tokens");
		const format = first?.body.response_format as { json_schema: object } | undefined;
		const schema = JSON.stringify(format?.json_schema);
		expect(schema).not.toMatch(/"\$schema"|"default"|"minimum"/);
	});

	it("falls back to a known model when the model list cannot be read", async () => {
		const sent = mockApi(null, [answer]);
		await generateReview(input, options("openai"));
		expect(sent[0]?.body.model).toBe("gpt-6.2-sol");
	});

	it("stops at once when the account has no quota", async () => {
		const quota = {
			status: 429,
			body: { error: { message: "You exceeded your current quota.", code: "insufficient_quota" } },
		};
		const sent = mockApi(null, [quota]);
		await expect(generateReview(input, options("openai"))).rejects.toThrow(/out of credit or quota/);
		expect(sent).toHaveLength(1);
	});

	it("explains a rejected key with the secret's name", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response(JSON.stringify({ error: { message: "Incorrect API key" } }), { status: 401 })),
		);
		const error = await generateReview(input, options("openai")).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ReviewError);
		expect((error as Error).message).toMatch(/OPENAI_API_KEY/);
	});

	it("reports a refusal instead of retrying", async () => {
		const refusal = { status: 200, body: { choices: [{ message: { content: null, refusal: "No." } }] } };
		mockApi(null, [refusal]);
		await expect(generateReview(input, options("openai", { model: "gpt-6.2-sol" }))).rejects.toThrow(
			/declined to answer: No\./,
		);
	});
});

describe("other providers", () => {
	it("DeepSeek: JSON mode with the schema in the prompt, max_tokens, and its effort levels", async () => {
		const sent = mockApi(["deepseek-v3-pro", "deepseek-v4-pro", "deepseek-flash"], [answer]);
		const result = await generateReview(input, options("deepseek"));
		expect(result.model).toBe("deepseek-v4-pro");
		const body = sent[0]?.body;
		expect(sent[0]?.url).toBe("https://api.deepseek.com/chat/completions");
		expect(body?.response_format).toEqual({ type: "json_object" });
		expect(body?.messages[0]?.content).toContain("matches this JSON schema");
		expect(body).toHaveProperty("max_tokens");
		expect(body).not.toHaveProperty("max_completion_tokens");
		expect(body?.reasoning_effort).toBe("high");
	});

	it("Mistral: a strict schema, max_tokens, and no effort", async () => {
		const sent = mockApi(["mistral-large-latest"], [answer]);
		await generateReview(input, options("mistral"));
		expect(sent[0]?.url).toBe("https://api.mistral.ai/v1/chat/completions");
		expect(sent[0]?.body).toMatchObject({ model: "mistral-large-latest", response_format: { type: "json_schema" } });
		expect(sent[0]?.body).toHaveProperty("max_tokens");
		expect(sent[0]?.body).not.toHaveProperty("reasoning_effort");
	});

	it("xAI and Cerebras use their own endpoints", async () => {
		const xai = mockApi(["grok-4.7", "grok-4", "grok-3"], [answer]);
		expect((await generateReview(input, options("xai"))).model).toBe("grok-4.7");
		expect(xai[0]?.url).toBe("https://api.x.ai/v1/chat/completions");
		const cerebras = mockApi(["qwen-3.8-27b", "gpt-oss-120b"], [answer]);
		expect((await generateReview(input, options("cerebras"))).model).toBe("gpt-oss-120b");
		expect(cerebras[0]?.url).toBe("https://api.cerebras.ai/v1/chat/completions");
	});

	it("OpenRouter: a free model that follows a schema, with the app headers", async () => {
		const sent = mockApi(
			[
				{ id: "big/model", supported_parameters: ["structured_outputs"], context_length: 200000 },
				{ id: "tiny/qwen3-4b:free", supported_parameters: ["structured_outputs"], context_length: 40000 },
				{ id: "z-ai/glm-5.3:free", supported_parameters: ["structured_outputs", "reasoning_effort"] },
				{ id: "meta/llama-4-maverick:free", supported_parameters: ["response_format"], context_length: 1000000 },
			],
			[answer],
		);
		const result = await generateReview(input, options("openrouter"));
		expect(result.model).toBe("z-ai/glm-5.3:free");
		expect(sent[0]?.headers["HTTP-Referer"]).toBe("https://github.com/Joelorbit/code-review");
		expect(sent[0]?.body).toMatchObject({ reasoning_effort: "medium", response_format: { type: "json_schema" } });
		expect(sent[0]?.body).toHaveProperty("max_tokens");
	});

	it("Ollama: no key, the best installed model, schema output", async () => {
		const sent = mockApi(["llama3.2:3b", "qwen2.5-coder:7b", "nomic-embed-text"], [answer]);
		const result = await generateReview(input, options("ollama", { apiKey: "" }));
		expect(result.model).toBe("qwen2.5-coder:7b");
		expect(sent[0]?.url).toBe("http://localhost:11434/v1/chat/completions");
		expect(sent[0]?.headers).not.toHaveProperty("Authorization");
		expect(sent[0]?.body.response_format).toMatchObject({ type: "json_schema", json_schema: { strict: false } });
	});

	it("Ollama: says how to start it when it is not running", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new TypeError("fetch failed");
			}),
		);
		await expect(generateReview(input, options("ollama", { apiKey: "" }))).rejects.toThrow(/Could not reach Ollama/);
	});

	it("an OpenAI-compatible server needs a base URL", async () => {
		await expect(generateReview(input, options("openai-compatible", { model: "m" }))).rejects.toThrow(/Set base-url/);
	});

	it("Azure OpenAI gets its key in the api-key header too", async () => {
		const sent = mockApi(null, [answer]);
		await generateReview(
			input,
			options("openai", { baseUrl: "https://acme.openai.azure.com/openai/v1/", model: "review-deployment" }),
		);
		expect(sent[0]?.url).toBe("https://acme.openai.azure.com/openai/v1/chat/completions");
		expect(sent[0]?.headers["api-key"]).toBe("test-key");
	});
});

describe("what servers refuse", () => {
	const compatible = options("openai-compatible", { baseUrl: "http://llm.test/v1", model: "m", effort: "high" });

	it("steps down from a strict schema to a plain schema, JSON mode, then the prompt", async () => {
		const refuse = (what: string): Reply => ({ status: 400, body: { error: { message: `${what} is not supported` } } });
		const sent = mockApi(null, [
			refuse("response_format json_schema strict"),
			refuse("json_schema"),
			refuse("response_format"),
			answer,
		]);
		await generateReview(input, compatible);
		expect(sent.map((s) => s.body.response_format)).toEqual([
			expect.objectContaining({ json_schema: expect.objectContaining({ strict: true }) }),
			expect.objectContaining({ json_schema: expect.objectContaining({ strict: false }) }),
			{ type: "json_object" },
			undefined,
		]);
		expect(sent[3]?.body.messages[0]?.content).toContain("matches this JSON schema");
	});

	it("drops reasoning_effort and swaps max_completion_tokens when refused", async () => {
		const sent = mockApi(null, [
			{ status: 400, body: { error: { message: "Unrecognized request argument: max_completion_tokens" } } },
			answer,
		]);
		await generateReview(input, options("openai-compatible", { baseUrl: "http://llm.test/v1", model: "m" }));
		expect(sent[0]?.body).toHaveProperty("max_completion_tokens");
		expect(sent[1]?.body).toHaveProperty("max_tokens");
		expect(sent[1]?.body).not.toHaveProperty("max_completion_tokens");

		const again = mockApi(null, [
			{ status: 400, body: { error: { message: "reasoning_effort is not supported by this model" } } },
			answer,
		]);
		await generateReview(input, options("openai", { model: "gpt-6.2-sol" }));
		expect(again[0]?.body).toHaveProperty("reasoning_effort");
		expect(again[1]?.body).not.toHaveProperty("reasoning_effort");
	});

	it("shrinks the answer reservation when the context is too small for it", async () => {
		const sent = mockApi(null, [
			(body) => ({
				status: 400,
				body: {
					error: {
						message: `This model's maximum context length is 8192 tokens. However, you requested ${3000 + Number(body.max_completion_tokens)} tokens (3000 in the messages, ${body.max_completion_tokens} in the completion).`,
					},
				},
			}),
			answer,
		]);
		await generateReview(input, compatible);
		expect(sent[0]?.body.max_completion_tokens).toBe(16000);
		expect(sent[1]?.body.max_completion_tokens).toBe(8192 - 3000 - 300);
	});

	it("tries the next model after two bad answers", async () => {
		const sent = mockApi(["openai/gpt-oss-120b", "llama-3.3-70b-versatile"], [ok("not json"), ok("{}"), answer]);
		const result = await generateReview(input, options("groq"));
		expect(sent.map((s) => s.body.model)).toEqual([
			"openai/gpt-oss-120b",
			"openai/gpt-oss-120b",
			"llama-3.3-70b-versatile",
		]);
		expect(result.model).toBe("llama-3.3-70b-versatile");
	});

	it("accepts answers that leave out the fields for earlier findings", async () => {
		const { fixed: _fixed, ...older } = review;
		const finding = {
			path: "a.ts",
			start_line: 1,
			line: 1,
			severity: "nit",
			category: "style",
			title: "t",
			explanation: "e",
			fix: "",
		};
		mockApi(null, [ok(JSON.stringify({ ...older, findings: [finding] }))]);
		const result = await generateReview(input, compatible);
		expect(result.value.fixed).toEqual([]);
		expect(result.value.findings[0]?.previous_id).toBe("");
	});
});

describe("large pull requests", () => {
	/** A server with a 20,000-token context that counts about four characters a token. */
	const smallContext = (body: Body): Reply => {
		const chars = body.messages.reduce((sum, m) => sum + m.content.length, 0);
		const prompt = Math.ceil(chars / 4);
		const out = Number(body.max_completion_tokens);
		if (prompt + out <= 20000) {
			const part = /<review_part index="(\d+)"/.exec(body.messages[1]?.content ?? "")?.[1];
			if (body.messages[0]?.content.includes("one walkthrough")) {
				return ok(JSON.stringify({ summary: "Merged walkthrough.", linked_issues: [] }));
			}
			const files = [
				...new Set([...(body.messages[1]?.content ?? "").matchAll(/^diff --git a\/(\S+)/gm)].map((m) => m[1])),
			];
			return ok(
				JSON.stringify({
					...review,
					summary: `Part ${part}.`,
					changes: [{ files, change: "Changed." }],
					findings: files.map((file) => ({
						path: file,
						start_line: 1,
						line: 1,
						severity: "suggestion",
						category: "bug",
						title: `In ${file}`,
						explanation: "e",
						fix: "",
						previous_id: "",
					})),
				}),
			);
		}
		return {
			status: 400,
			body: {
				error: {
					message: `This model's maximum context length is 20000 tokens. However, you requested ${prompt + out} tokens (${prompt} in the messages, ${out} in the completion).`,
				},
			},
		};
	};

	const fileDiff = (name: string) =>
		`diff --git a/${name} b/${name}\n@@ -0,0 +1,900 @@\n${Array.from({ length: 900 }, (_, i) => `${String(i + 1).padStart(4)} +const v${i} = "${name}";`).join("\n")}`;

	it("reviews the diff in parts and merges them into one review", async () => {
		const diff = ["a.ts", "b.ts", "c.ts"].map(fileDiff).join("\n");
		expect(diff.length).toBeGreaterThan(60_000);
		const sent = mockApi(
			null,
			Array.from({ length: 20 }, () => smallContext),
		);
		const result = await generateReview(
			{ ...input, diff },
			options("openai-compatible", { baseUrl: "http://llm.test/v1", model: "m" }),
		);
		expect(result.model).toMatch(/^m \(reviewed in \d parts to fit the provider's limit\)$/);
		expect(result.value.summary).toBe("Merged walkthrough.");
		expect(result.value.findings.map((f) => f.path).sort()).toEqual(["a.ts", "b.ts", "c.ts"]);
		const parts = sent.filter((s) => s.body.messages[1]?.content.includes("<review_part"));
		expect(parts.length).toBeGreaterThanOrEqual(2);
		for (const part of parts) expect(part.body.messages[1]?.content).toContain("The other parts cover:");
	});

	it("gives up with advice when even one line does not fit", async () => {
		const diff = `diff --git a/min.js b/min.js\n@@ -0,0 +1 @@\n   1 +${"x".repeat(120_000)}`;
		mockApi(
			null,
			Array.from({ length: 20 }, () => smallContext),
		);
		await expect(
			generateReview({ ...input, diff }, options("openai-compatible", { baseUrl: "http://llm.test/v1", model: "m" })),
		).rejects.toThrow(/cannot be split further\. Split the pull request/);
	});
});

describe("model choice helpers", () => {
	it("sorts versioned model ids newest first", () => {
		expect(
			newestModels(["gpt-6-sol", "gpt-6.10-sol", "gpt-6.2-sol", "gpt-6.2-terra"], /^gpt-(\d+)(?:\.(\d+))?-sol$/),
		).toEqual(["gpt-6.10-sol", "gpt-6.2-sol", "gpt-6-sol"]);
	});

	it("prefers coding models among installed Ollama models", () => {
		expect(ollamaCandidates(["llama3.1:8b", "qwen2.5-coder:32b", "qwen2.5-coder:7b", "gemma3:4b"])).toEqual([
			"qwen2.5-coder:32b",
			"qwen2.5-coder:7b",
		]);
	});

	it("reads OLLAMA_HOST with or without a scheme", () => {
		const saved = process.env.OLLAMA_HOST;
		try {
			delete process.env.OLLAMA_HOST;
			expect(ollamaBase()).toBe("http://localhost:11434/v1");
			process.env.OLLAMA_HOST = "gpu-box:11434";
			expect(ollamaBase()).toBe("http://gpu-box:11434/v1");
			process.env.OLLAMA_HOST = "https://ollama.example.com/";
			expect(ollamaBase()).toBe("https://ollama.example.com/v1");
		} finally {
			if (saved === undefined) delete process.env.OLLAMA_HOST;
			else process.env.OLLAMA_HOST = saved;
		}
	});

	it("skips small and non-JSON OpenRouter models and picks a second family", () => {
		const catalog = new Map([
			["qwen/qwen3-8b:free", { params: new Set(["structured_outputs"]) }],
			["z-ai/glm-5.3:free", { params: new Set(["structured_outputs"]), context: 200000 }],
			["z-ai/glm-5:free", { params: new Set(["structured_outputs"]), context: 100000 }],
			["deepseek/deepseek-v4:free", { params: new Set(["response_format"]) }],
			["chat/only:free", { params: new Set(["temperature"]) }],
			["paid/model", { params: new Set(["structured_outputs"]) }],
		]);
		expect(openRouterCandidates(catalog)).toEqual(["z-ai/glm-5.3:free", "deepseek/deepseek-v4:free"]);
	});

	it("finds the JSON in fenced or reasoned answers", () => {
		expect(extractJson('```json\n{"a": 1}\n```')).toEqual({ a: 1 });
		expect(extractJson('<think>maybe {"no": 1}</think>\n{"a": 2}')).toEqual({ a: 2 });
		expect(extractJson('Here is the review:\n{"a": {"b": 3}}\nThanks.')).toEqual({ a: { b: 3 } });
		expect(() => extractJson("no json here")).toThrow();
	});
});
