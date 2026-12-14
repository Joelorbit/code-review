import { describe, expect, it } from "vitest";
import { aliasesFromTsconfig, askedQuestion, importedFiles, linkedIssues, listableTree } from "../src/context.js";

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
