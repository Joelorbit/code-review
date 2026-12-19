import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addedLines, builtInChecks, maskSecrets, maskValue, mergeChecks } from "../src/checks.js";
import { parseCommand, ticketKeys } from "../src/context.js";
import { exampleTests, safeTestFiles } from "../src/extras.js";
import type { Changed } from "../src/gather.js";
import { addLearning, LEARNINGS_MARKER, learningsBody, MAX_LEARNINGS, parseLearnings } from "../src/learnings.js";
import type { Finding } from "../src/review.js";
import { fetchTickets } from "../src/tickets.js";
import { VERSION } from "../src/version.js";

// Fake credentials are put together at run time, so this file never holds a
// string that secret scanners (GitHub push protection, our own checks) flag.
const join = (...parts: string[]) => parts.join("");
const githubToken = join("gh", "p_", "a1B2c3D4e5".repeat(4));
const awsKey = join("AK", "IA", "Q7RT5W3XZ2LMN4PB");
const openAiKey = join("sk-", "proj-", "Zq8".repeat(16));
const keyBody = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7".repeat(2);
const beginKey = join("-----BEGIN ", "PRIVATE KEY-----");
const endKey = join("-----END ", "PRIVATE KEY-----");

const changed = (filename: string, patch: string, status = "modified"): Changed =>
	({ filename, patch, status, additions: 1, deletions: 0 }) as Changed;

const modelFinding = (over: Partial<Finding> = {}): Finding => ({
	path: "src/a.ts",
	start_line: 3,
	line: 3,
	severity: "suggestion",
	category: "security",
	title: "Hard-coded token",
	explanation: "e",
	fix: "",
	previous_id: "",
	...over,
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});
vi.spyOn(console, "log").mockImplementation(() => undefined);

describe("addedLines", () => {
	it("numbers added lines by the new file", () => {
		const patch = "@@ -1,3 +1,4 @@\n a\n-b\n+c\n+d\n e\n\\ No newline at end of file";
		expect(addedLines(patch)).toEqual([
			{ line: 2, text: "c" },
			{ line: 3, text: "d" },
		]);
	});
});

describe("built-in checks", () => {
	it("finds a secret on an added line, masks it, and keeps a stable id", () => {
		const patch = `@@ -1,2 +1,3 @@\n const a = 1;\n+const token = "${githubToken}";\n const b = 2;`;
		const [hit, ...rest] = builtInChecks([changed("src/a.ts", patch)]);
		expect(rest).toEqual([]);
		expect(hit).toMatchObject({ path: "src/a.ts", line: 2, severity: "blocker", category: "security" });
		expect(hit?.title).toBe("Possible GitHub token in the code");
		expect(hit?.explanation).not.toContain(githubToken);
		expect(hit?.explanation).toContain(maskValue(githubToken));
		expect(hit?.id).toMatch(/^check-[0-9a-f]{10}$/);
		// The same secret a line lower, after another push, keeps its id, so its comment is not repeated.
		const moved = `@@ -1,2 +1,4 @@\n const a = 1;\n+// note\n+const token = "${githubToken}";\n const b = 2;`;
		expect(builtInChecks([changed("src/a.ts", moved)])[0]?.id).toBe(hit?.id);
	});

	it("ignores removed and unchanged lines, placeholders, and allowed test values", () => {
		const patch = [
			"@@ -1,3 +1,3 @@",
			`-const old = "${awsKey}";`,
			` const kept = "${awsKey}";`,
			`+const example = "${join("AK", "IA", "IOSFODNN7EXAMPLE")}";`,
			`+const fixture = "${awsKey}"; // pragma: allowlist secret`,
		].join("\n");
		expect(builtInChecks([changed("src/a.ts", patch)])).toEqual([]);
		expect(builtInChecks([changed("src/a.ts", `@@ -0,0 +1 @@\n+${awsKey}`, "removed")])).toEqual([]);
	});

	it("flags conflict markers in code, and in docs only as a whole block", () => {
		const block = "@@ -0,0 +1,5 @@\n+<<<<<<< HEAD\n+a\n+=======\n+b\n+>>>>>>> main";
		const [code] = builtInChecks([changed("src/a.ts", block)]);
		expect(code).toMatchObject({ line: 1, severity: "blocker", category: "bug" });
		expect(code?.explanation).toContain("1 more marker line follow");
		expect(builtInChecks([changed("README.md", block)])).toHaveLength(1);
		expect(builtInChecks([changed("README.md", "@@ -0,0 +1,2 @@\n+Title\n+>>>>>>> quoted")])).toEqual([]);
	});

	it("flags focused tests only in test files", () => {
		const patch = "@@ -0,0 +1,2 @@\n+it.only('works', () => {});\n+fdescribe('x', () => {});";
		expect(builtInChecks([changed("src/a.test.ts", patch)]).map((f) => f.line)).toEqual([1, 2]);
		expect(builtInChecks([changed("src/a.ts", patch)])).toEqual([]);
	});

	it("flags debugger statements, not the word in a string", () => {
		const js = "@@ -0,0 +1,2 @@\n+  debugger;\n+const s = 'debugger';";
		expect(builtInChecks([changed("src/a.ts", js)])).toMatchObject([{ line: 1, severity: "suggestion" }]);
		const py = "@@ -0,0 +1,2 @@\n+    breakpoint()\n+import pdb; pdb.set_trace()";
		expect(builtInChecks([changed("app/x.py", py)]).map((f) => f.line)).toEqual([1, 2]);
	});

	it("drops a model finding about the same line and category", () => {
		const patch = `@@ -1,2 +1,3 @@\n a\n b\n+const t = "${githubToken}";`;
		const checks = builtInChecks([changed("src/a.ts", patch)]);
		const merged = mergeChecks([modelFinding(), modelFinding({ line: 9 }), modelFinding({ category: "bug" })], checks);
		expect(merged.map((f) => `${f.line}:${f.category}`)).toEqual(["3:security", "9:security", "3:bug"]);
		expect(merged[0]).toBe(checks[0]);
	});
});

describe("maskSecrets", () => {
	it("masks known key formats and leaves other text alone", () => {
		const text = `a = "${openAiKey}"\nb = "${awsKey}"\nc = "plain text"`;
		const masked = maskSecrets(text);
		expect(masked).not.toContain(openAiKey);
		expect(masked).not.toContain(awsKey);
		expect(masked).toContain(`${maskValue(awsKey)}[masked]`);
		expect(masked).toContain('c = "plain text"');
		expect(maskSecrets("nothing secret\nhere")).toBe("nothing secret\nhere");
	});

	it("masks private key bodies in diffs and in JSON strings, keeping line numbers", () => {
		const diff = `  10 +${beginKey}\n  11 +${keyBody}\n  12 +${endKey}`;
		const masked = maskSecrets(diff);
		expect(masked).not.toContain(keyBody.slice(0, 40));
		expect(masked).toContain("  11 +[masked]");
		const json = `"private_key": "${beginKey}\\n${keyBody}\\n${endKey}\\n"`;
		expect(maskSecrets(json)).not.toContain(keyBody.slice(0, 40));
		const cut = `  1 +${beginKey}\n  2 +${keyBody}`;
		expect(maskSecrets(cut)).not.toContain(keyBody.slice(0, 40));
	});

	it("shows only the start of a value", () => {
		expect(maskValue(githubToken)).toBe(`${githubToken.slice(0, 7)}…`);
		expect(maskValue(githubToken).length).toBeLessThan(githubToken.length / 4);
	});
});

describe("parseCommand", () => {
	it.each([
		["/ask why is this here?", { name: "ask", question: "why is this here?" }],
		["/ASK\nmultiline\nquestion", { name: "ask", question: "multiline\nquestion" }],
		["/learn  Use our logger, not console.log ", { name: "learn", rule: "Use our logger, not console.log" }],
		["/review", { name: "review" }],
		["/pause please", { name: "pause" }],
		["/Resume", { name: "resume" }],
		["/resolve", { name: "resolve" }],
		["/test", { name: "tests" }],
		["/tests for the parser", { name: "tests" }],
		["/docstring", { name: "docstrings" }],
		["/help", { name: "help" }],
	])("%s", (body, expected) => {
		expect(parseCommand(body)).toEqual(expected);
	});

	it("ignores other comments", () => {
		for (const body of ["looks good", "/reviewer please", "please /review", "/testing", "/asking"]) {
			expect(parseCommand(body), body).toBeNull();
		}
	});
});

describe("ticketKeys", () => {
	it("reads keys from the branch first, then the text, with closing keywords", () => {
		expect(ticketKeys("Implements PAY-12. Fixes ENG-7, see UTF-8 and ISO-8601.", "feature/eng-7-login")).toEqual([
			{ key: "ENG-7", closes: true },
			{ key: "PAY-12", closes: false },
		]);
	});

	it("skips look-alikes, lower-case words, and parts of URLs or paths", () => {
		expect(ticketKeys("Uses SHA-256 and GPT-4, not eng-3; docs/ENG-9.md and https://x.io/ABC-1", "")).toEqual([]);
	});
});

describe("fetchTickets", () => {
	it("reads Linear issues and skips keys that do not exist", async () => {
		const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
			const { variables } = JSON.parse(String(init?.body)) as { variables: { id: string } };
			const issue =
				variables.id === "ENG-7"
					? {
							identifier: "ENG-7",
							title: "Session end",
							description: "- logs out",
							url: "https://linear.app/a/issue/ENG-7",
						}
					: null;
			return new Response(JSON.stringify({ data: { issue } }), { status: 200 });
		});
		vi.stubGlobal("fetch", fetch);
		const tickets = await fetchTickets(
			[
				{ key: "BUILD-2", closes: false },
				{ key: "ENG-7", closes: true },
			],
			{ jiraUrl: "", jiraEmail: "", jiraToken: "", linearKey: "lin_test" },
		);
		expect(tickets).toEqual([
			{
				ref: "ENG-7",
				title: "Session end",
				body: "- logs out",
				closes: true,
				url: "https://linear.app/a/issue/ENG-7",
			},
		]);
		expect(fetch.mock.calls[0]?.[1]?.headers).toMatchObject({ Authorization: "lin_test" });
	});

	it("reads Jira issues with basic auth, and does nothing when no tracker is set", async () => {
		const fetch = vi.fn(
			async (_url: string, _init?: RequestInit) =>
				new Response(JSON.stringify({ key: "PAY-12", fields: { summary: "Refunds", description: "Do it" } }), {
					status: 200,
				}),
		);
		vi.stubGlobal("fetch", fetch);
		const config = { jiraUrl: "https://acme.atlassian.net/", jiraEmail: "me@acme.dev", jiraToken: "t", linearKey: "" };
		const [ticket] = await fetchTickets([{ key: "PAY-12", closes: false }], config);
		expect(ticket).toMatchObject({ ref: "PAY-12", title: "Refunds", url: "https://acme.atlassian.net/browse/PAY-12" });
		expect(fetch.mock.calls[0]?.[0]).toBe(
			"https://acme.atlassian.net/rest/api/2/issue/PAY-12?fields=summary,description",
		);
		expect(fetch.mock.calls[0]?.[1]?.headers).toMatchObject({
			Authorization: `Basic ${Buffer.from("me@acme.dev:t").toString("base64")}`,
		});
		fetch.mockClear();
		expect(
			await fetchTickets([{ key: "PAY-12", closes: false }], {
				jiraUrl: "",
				jiraEmail: "",
				jiraToken: "",
				linearKey: "",
			}),
		).toEqual([]);
		expect(fetch).not.toHaveBeenCalled();
	});
});

describe("learnings", () => {
	it("adds rules with who added them, and reads them back without that", () => {
		const first = addLearning(null, "  Use the shared   logger ", "ana", 4);
		expect(first.startsWith(LEARNINGS_MARKER)).toBe(true);
		const second = addLearning(first, "Money is in integer cents", "bo", 9);
		expect(second).toContain("- Money is in integer cents <!-- added by @bo in #9 -->");
		expect(parseLearnings(second)).toEqual(["Use the shared logger", "Money is in integer cents"]);
	});

	it("reads only list lines, and at most the limit", () => {
		expect(parseLearnings(`${learningsBody()}\nnot a rule\n-also not\n- yes`)).toEqual(["yes"]);
		const many = Array.from({ length: MAX_LEARNINGS + 5 }, (_, i) => `- rule ${i}`).join("\n");
		expect(parseLearnings(many)).toHaveLength(MAX_LEARNINGS);
		expect(parseLearnings(undefined)).toEqual([]);
	});
});

describe("/tests helpers", () => {
	it("keeps only test files at safe paths", () => {
		const files = [
			{ path: "./src/a.test.ts", content: "ok" },
			{ path: "tests/test_parser.py", content: "ok\n" },
			{ path: "../outside.test.ts", content: "x" },
			{ path: "/etc/passwd.test", content: "x" },
			{ path: ".github/workflows/x.test.yml", content: "x" },
			{ path: "src/a.ts", content: "not a test" },
			{ path: "pkg/a_test.go", content: "ok" },
		];
		expect(safeTestFiles(files)).toEqual([
			{ path: "src/a.test.ts", content: "ok\n" },
			{ path: "tests/test_parser.py", content: "ok\n" },
			{ path: "pkg/a_test.go", content: "ok\n" },
		]);
	});

	it("picks example tests for the changed files first", () => {
		const tree = ["src/a.ts", "test/other.test.ts", "test/parser.test.ts", "README.md"];
		expect(exampleTests(["src/parser.ts"], tree, 2)).toEqual(["test/parser.test.ts", "test/other.test.ts"]);
	});
});

describe("version", () => {
	it("matches package.json and the changelog", () => {
		const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
		expect(VERSION).toBe(pkg.version);
		expect(readFileSync("CHANGELOG.md", "utf8")).toContain(`## ${VERSION} (`);
	});
});
