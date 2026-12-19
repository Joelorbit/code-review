import { describe, expect, it } from "vitest";
import { aliasesFromTsconfig, askedQuestion, importedFiles, linkedIssues, listableTree } from "../src/context.js";
import { buildDiff, gatherContext, type Source, withoutSecrets } from "../src/gather.js";

describe("linkedIssues", () => {
	it("finds #refs and issue URLs, marks closing keywords, skips the PR itself", () => {
		const text =
			"Closes #5. Part of #1, see #22 and https://github.com/o/r/issues/7.\nFixes: #9 &#38; a/b#3 https://github.com/x/y/issues/8";
		expect(linkedIssues(text, "o/r", 22)).toEqual([
			{ number: 5, closes: true },
			{ number: 1, closes: false },
			{ number: 7, closes: false },
			{ number: 9, closes: true },
		]);
	});
});

describe("importedFiles", () => {
	const tree = new Set([
		"src/app/page.tsx",
		"src/lib/db.ts",
		"src/lib/util/index.ts",
		"src/features/deals/actions.ts",
		"app/models.py",
		"app/services/__init__.py",
		"app/services/pay.py",
	]);

	it("resolves relative, aliased, dynamic, and index imports in TypeScript", () => {
		const source = [
			'import { db } from "../lib/db";',
			'import type { X } from "@/features/deals/actions";',
			'export * from "@/lib/util";',
			'const m = await import("./missing");',
			'import React from "react";',
		].join("\n");
		const aliases = aliasesFromTsconfig('{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }');
		expect(importedFiles("src/app/page.tsx", source, tree, aliases).sort()).toEqual([
			"src/features/deals/actions.ts",
			"src/lib/db.ts",
			"src/lib/util/index.ts",
		]);
	});

	it("resolves absolute and relative Python imports", () => {
		const source = "from app.models import Deal\nfrom .services import pay\nimport os\n";
		expect(importedFiles("app/views.py", source, tree, {}).sort()).toEqual([
			"app/models.py",
			"app/services/__init__.py",
		]);
	});
});

describe("aliasesFromTsconfig", () => {
	it("reads paths from tsconfig with comments and trailing commas", () => {
		const text = `{
			// comment
			"compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"], "~lib/*": ["lib/*"], }, /* x */ },
		}`;
		expect(aliasesFromTsconfig(text)).toEqual({ "@/": "src/", "~lib/": "lib/" });
		expect(aliasesFromTsconfig("not json")).toEqual({});
		expect(aliasesFromTsconfig(null)).toEqual({});
	});
});

describe("askedQuestion", () => {
	it("returns the text after /ask only when the comment starts with it", () => {
		expect(askedQuestion("/ask why is this a blocker?")).toBe("why is this a blocker?");
		expect(askedQuestion("  /ASK\nmulti\nline")).toBe("multi\nline");
		expect(askedQuestion("/ask")).toBe("");
		expect(askedQuestion("please /ask this")).toBeNull();
		expect(askedQuestion("/asking")).toBeNull();
	});
});

describe("listableTree", () => {
	it("drops vendored, generated, and binary paths", () => {
		expect(
			listableTree(["src/a.ts", "node_modules/x/i.js", "dist/index.mjs", "logo.png", "yarn.lock", "README.md"]),
		).toEqual(["src/a.ts", "README.md"]);
	});
});

describe("secrets files", () => {
	const added = (filename: string, patch: string) => ({ filename, status: "added", additions: 1, deletions: 0, patch });
	const env = added(".env", "@@ -0,0 +1 @@\n+DB_PASSWORD=hunter2");

	it("go to the provider by name only", () => {
		const { diff } = buildDiff(withoutSecrets([env, added("src/a.ts", "@@ -0,0 +1 @@\n+export const a = 1;")]));
		expect(diff).toContain(
			"diff --git a/.env b/.env (added, +1 -0)\n(contents withheld: it looks like a secrets file)",
		);
		expect(diff).not.toContain("hunter2");
		expect(diff).toContain("export const a = 1;");
	});

	it("are never read as changed files or as imported files", async () => {
		const disk: Record<string, string> = {
			".env": "DB_PASSWORD=hunter2",
			"src/a.ts": 'import creds from "./credentials.json";\nexport const a = creds;',
			"src/credentials.json": '{ "client_secret": "hunter2" }',
		};
		const read: string[] = [];
		const source: Source = {
			read: async (path) => {
				read.push(path);
				return disk[path] ?? null;
			},
			tree: async () => Object.keys(disk),
			readGuideline: async () => null,
		};
		const files = [env, added("src/a.ts", "@@ -0,0 +1,2 @@\n+import creds from './credentials.json';")];
		const gathered = await gatherContext(source, files, { maxContextChars: 100_000, guidelinePaths: [] });
		expect(gathered.files.map((f) => f.path)).toEqual(["src/a.ts"]);
		expect(gathered.related).toEqual([]);
		expect(read).not.toContain(".env");
		expect(read).not.toContain("src/credentials.json");
	});
});
