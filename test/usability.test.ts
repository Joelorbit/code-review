import { describe, expect, it } from "vitest";
import { parseCommand } from "../src/context.js";
import { globToRegExp, ignoredBy, splitGitDiff } from "../src/diff.js";
import { buildDiff, reviewable } from "../src/gather.js";
import { fitBody } from "../src/github.js";
import { helpBody, textReport } from "../src/report.js";
import type { ReviewResult } from "../src/review.js";

describe("ignoredBy", () => {
	const ignored = ignoredBy("docs/**, *.snap\n generated/, src/*.gen.ts");
	it.each([
		["docs/a.md", true],
		["docs/deep/b.md", true],
		["src/__snapshots__/x.snap", true],
		["generated/api.ts", true],
		["src/x.gen.ts", true],
		["src/sub/x.gen.ts", false],
		["src/docs/a.md", false],
		["src/main.ts", false],
	])("%s -> %s", (path, expected) => {
		expect(ignored(path)).toBe(expected);
	});

	it("ignores nothing for an empty list", () => {
		expect(ignoredBy("")("anything.ts")).toBe(false);
	});

	it("escapes regular expression characters", () => {
		expect(globToRegExp("a+b.(c)").test("a+b.(c)")).toBe(true);
		expect(globToRegExp("a+b.(c)").test("aab.(c)")).toBe(false);
	});

	it("matches **/ at the start against the root too", () => {
		expect(globToRegExp("**/fixtures/*.json").test("fixtures/a.json")).toBe(true);
		expect(globToRegExp("**/fixtures/*.json").test("x/y/fixtures/a.json")).toBe(true);
	});
});

const gitDiff = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,2 +1,2 @@
 keep
-old
+new
diff --git a/src/new.ts b/src/new.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1,2 @@
+one
+two
diff --git a/gone.ts b/gone.ts
deleted file mode 100644
--- a/gone.ts
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/old/name.ts b/new/name.ts
similarity 100%
rename from old/name.ts
rename to new/name.ts
diff --git a/logo.png b/logo.png
Binary files a/logo.png and b/logo.png differ
`;

describe("splitGitDiff", () => {
	const files = splitGitDiff(gitDiff);

	it("finds every file with its status and counts", () => {
		expect(files.map((f) => [f.filename, f.status, f.additions, f.deletions])).toEqual([
			["src/a.ts", "modified", 1, 1],
			["src/new.ts", "added", 2, 0],
			["gone.ts", "removed", 0, 1],
			["new/name.ts", "renamed", 0, 0],
			["logo.png", "modified", 0, 0],
		]);
	});

	it("keeps only the hunks as the patch", () => {
		expect(files[0]?.patch).toBe("@@ -1,2 +1,2 @@\n keep\n-old\n+new");
		expect(files[1]?.patch).toBe("@@ -0,0 +1,2 @@\n+one\n+two");
		expect(files[3]?.patch).toBeUndefined();
	});

	it("builds a numbered diff with commentable lines", () => {
		const { diff, commentable } = buildDiff(reviewable(files, () => false));
		expect([...(commentable.get("src/new.ts") ?? [])]).toEqual([1, 2]);
		expect(diff).toContain("diff --git a/src/a.ts b/src/a.ts (modified, +1 -1)");
		expect(diff).not.toContain("logo.png");
	});

	it("drops ignored files", () => {
		expect(reviewable(files, ignoredBy("src/**")).map((f) => f.filename)).toEqual(["gone.ts", "new/name.ts"]);
	});
});

describe("parseCommand", () => {
	it.each([
		["/ask why?", { name: "ask", question: "why?" }],
		["  /ASK", { name: "ask", question: "" }],
		["/review", { name: "review" }],
		["/review please", { name: "review" }],
		["/help", { name: "help" }],
		["/reviewer", null],
		["please /review", null],
		["looks good", null],
	])("%j", (body, expected) => {
		expect(parseCommand(body)).toEqual(expected);
	});
});

const result: ReviewResult = {
	summary: "Adds a cache.",
	changes: [{ files: ["src/cache.ts"], change: "New cache." }],
	diagram: "",
	linked_issues: [],
	effort: 2,
	effort_minutes: 10,
	findings: [
		{
			path: "src/cache.ts",
			start_line: 3,
			line: 4,
			severity: "suggestion",
			category: "performance",
			title: "Unbounded growth",
			explanation: "Entries are never evicted.",
			fix: "",
			previous_id: "",
		},
		{
			path: "src/cache.ts",
			start_line: 9,
			line: 9,
			severity: "blocker",
			category: "bug",
			title: "Wrong key",
			explanation: "Uses the value as the key.",
			previous_id: "",
			fix: "map.set(key, value);",
		},
	],
	fixed: [],
};

describe("textReport", () => {
	it("lists blockers first and states the verdict", () => {
		const text = textReport(result, "REQUEST_CHANGES", "test-model");
		expect(text.indexOf("[blocker]")).toBeLessThan(text.indexOf("[suggestion]"));
		expect(text).toContain("src/cache.ts:3-4");
		expect(text).toContain("+ map.set(key, value);");
		expect(text).toContain("✗ Changes needed: 1 blocker(s).");
		expect(text).toContain("Reviewed by test-model.");
		expect(text).not.toContain("\u001b[");
	});

	it("approves a clean change", () => {
		expect(textReport({ ...result, findings: [] }, "APPROVE", "m")).toContain("✓ Looks good");
	});
});

describe("helpBody", () => {
	it("names every command and the review job", () => {
		const body = helpBody("ai-review");
		for (const command of ["/ask", "/review", "/help", "**ai-review**"]) expect(body).toContain(command);
	});
});

describe("textReport fixes", () => {
	it("keeps the indentation of the first fix line", () => {
		const finding = { ...result.findings[1], fix: "  map.set(key, value);" } as ReviewResult["findings"][number];
		expect(textReport({ ...result, findings: [finding] }, "REQUEST_CHANGES", "m")).toContain(
			"+   map.set(key, value);",
		);
	});
});

describe("fitBody", () => {
	it("leaves short bodies alone", () => {
		expect(fitBody("short")).toBe("short");
	});

	it("cuts long bodies to the limit and keeps the state comment", () => {
		const state = '\n<!-- code-review:state {"sha":"a"} -->';
		const body = `${"x".repeat(200)}${state}`;
		const cut = fitBody(body, 120);
		expect(cut.length).toBeLessThanOrEqual(120);
		expect(cut.endsWith(state)).toBe(true);
		expect(cut).toContain("Cut to fit");
	});
});
