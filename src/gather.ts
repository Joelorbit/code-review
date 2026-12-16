/**
 * Collects what the reviewer reads besides the diff: the full text of changed
 * files, the files they import, the repository file list, and the rule files.
 * The same logic serves the GitHub action and the local command line.
 */
import { aliasesFromTsconfig, importedFiles, listableTree } from "./context.js";
import { commentableLines, isSkippedFile, numberPatch } from "./diff.js";
import type { SourceFile } from "./review.js";

export interface Source {
	/** File text in the reviewed version, or null when it does not exist. */
	read(path: string): Promise<string | null>;
	/** Every file path in the reviewed version. */
	tree(): Promise<string[]>;
	/** A rule file, read from the trusted version (the base branch on GitHub). */
	readGuideline(path: string): Promise<string | null>;
}

export interface Changed {
	filename: string;
	status: string;
	additions: number;
	deletions: number;
	patch?: string;
}

/** Changed files worth reviewing: no lock files, build output, binaries, or ignored paths. */
export function reviewable<T extends Changed>(files: T[], ignored: (path: string) => boolean): T[] {
	return files.filter((f) => !isSkippedFile(f.filename) && !ignored(f.filename));
}

export function buildDiff(files: Changed[]): { diff: string; commentable: Map<string, Set<number>> } {
	const commentable = new Map<string, Set<number>>();
	const parts: string[] = [];
	for (const f of files) {
		const header = `diff --git a/${f.filename} b/${f.filename} (${f.status}, +${f.additions} -${f.deletions})`;
		if (!f.patch) {
			parts.push(`${header}\n(binary or too large to show)`);
			continue;
		}
		commentable.set(f.filename, commentableLines(f.patch));
		parts.push(`${header}\n${numberPatch(f.patch)}`);
	}
	return { diff: parts.join("\n\n"), commentable };
}

export async function readGuidelines(source: Source, paths: string[]): Promise<SourceFile[]> {
	const guidelines: SourceFile[] = [];
	for (const path of paths) {
		const content = await source.readGuideline(path);
		if (content) guidelines.push({ path, content: content.slice(0, 60000) });
	}
	return guidelines;
}

export interface Gathered {
	files: SourceFile[];
	related: SourceFile[];
	tree: string[];
	guidelines: SourceFile[];
}

export async function gatherContext(
	source: Source,
	files: Changed[],
	options: { maxContextChars: number; guidelinePaths: string[] },
): Promise<Gathered> {
	let paths: string[] = [];
	try {
		paths = await source.tree();
	} catch (error) {
		console.log(`::warning::Could not list repository files: ${error instanceof Error ? error.message : error}`);
	}
	const treeSet = new Set(paths);

	// Full text of changed files gives the reviewer context outside the hunks.
	let budget = options.maxContextChars;
	const full: SourceFile[] = [];
	for (const f of files) {
		if (f.status === "removed" || !f.patch) continue;
		const content = await source.read(f.filename);
		if (content === null || content.length > budget) continue;
		budget -= content.length;
		full.push({ path: f.filename, content });
	}

	// Files the changed code imports, so calls into them can be checked.
	const related: SourceFile[] = [];
	if (treeSet.size > 0) {
		const aliases = treeSet.has("tsconfig.json") ? aliasesFromTsconfig(await source.read("tsconfig.json")) : {};
		const changed = new Set(files.map((f) => f.filename));
		const wanted = new Set<string>();
		for (const f of full) for (const path of importedFiles(f.path, f.content, treeSet, aliases)) wanted.add(path);
		let relatedBudget = Math.min(budget, 120_000);
		for (const path of wanted) {
			if (related.length >= 20) break;
			if (changed.has(path) || isSkippedFile(path)) continue;
			const content = await source.read(path);
			if (content === null || content.length > relatedBudget) continue;
			relatedBudget -= content.length;
			related.push({ path, content });
		}
	}

	return {
		files: full,
		related,
		tree: listableTree(paths),
		guidelines: await readGuidelines(source, options.guidelinePaths),
	};
}
