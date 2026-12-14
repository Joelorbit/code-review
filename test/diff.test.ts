import { describe, expect, it } from "vitest";
import { commentableLines, isSkippedFile, numberPatch } from "../src/diff.js";

const patch = [
	"@@ -1,4 +1,5 @@",
	" import a from 'a';",
	"-const x = 1;",
	"+const x = 2;",
	"+const y = 3;",
	" export { x };",
	"@@ -20,2 +21,2 @@ function f() {",
	"-  return 1;",
	"+  return 2;",
	"\\ No newline at end of file",
].join("\n");

describe("commentableLines", () => {
	it("lists right-side added and context lines, skipping removed ones", () => {
		expect([...commentableLines(patch)]).toEqual([1, 2, 3, 4, 21]);
	});
});

describe("numberPatch", () => {
	it("prefixes right-side lines with their new-file number", () => {
		const out = numberPatch(patch).split("\n");
		expect(out[1]).toBe("   1  import a from 'a';");
		expect(out[2]).toBe("     -const x = 1;");
		expect(out[3]).toBe("   2 +const x = 2;");
		expect(out[8]).toBe("  21 +  return 2;");
	});
});

describe("isSkippedFile", () => {
	it("skips lock files, build output and binaries", () => {
		expect(isSkippedFile("package-lock.json")).toBe(true);
		expect(isSkippedFile("web/dist/app.js")).toBe(true);
		expect(isSkippedFile("public/logo.PNG")).toBe(true);
		expect(isSkippedFile("src/app/page.tsx")).toBe(false);
	});
});
