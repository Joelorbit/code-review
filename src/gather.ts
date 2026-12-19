import { aliasesFromTsconfig, importedFiles, listableTree } from "./context.js";
import { commentableLines, isSecretFile, isSkippedFile, numberPatch } from "./diff.js";
import type { SourceFile } from "./review.js";

export interface Source {
	read(path: string): Promise<string | null>;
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
	withheld?: boolean;
}

export function reviewable<T extends Changed>(files: T[], ignored: (path: string) => boolean): T[] {
	return files.filter((f) => !isSkippedFile(f.filename) && !ignored(f.filename));
}

/** A file that looks like it holds secrets goes to the provider by name only; its contents stay where the review runs. */
export function withoutSecrets<T extends Changed>(files: T[]): T[] {
	return files.map((f) => (isSecretFile(f.filename) ? { ...f, patch: undefined, withheld: true } : f));
}

export function buildDiff(files: Changed[]): { diff: string; commentable: Map<string, Set<number>> } {
	const commentable = new Map<string, Set<number>>();
	const parts: string[] = [];
	for (const f of files) {
		const header = `diff --git a/${f.filename} b/${f.filename} (${f.status}, +${f.additions} -${f.deletions})`;
		if (!f.patch) {
			parts.push(
				`${header}\n(${f.withheld ? "contents withheld: it looks like a secrets file" : "binary or too large to show"})`,
			);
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

	let budget = options.maxContextChars;
	const full: SourceFile[] = [];
	for (const f of files) {
		if (f.status === "removed" || !f.patch || isSecretFile(f.filename)) continue;
		const content = await source.read(f.filename);
		if (content === null || content.length > budget) continue;
		budget -= content.length;
		full.push({ path: f.filename, content });
	}

	const related: SourceFile[] = [];
	if (treeSet.size > 0) {
		const aliases = treeSet.has("tsconfig.json") ? aliasesFromTsconfig(await source.read("tsconfig.json")) : {};
		const changed = new Set(files.map((f) => f.filename));
		const wanted = new Set<string>();
		for (const f of full) for (const path of importedFiles(f.path, f.content, treeSet, aliases)) wanted.add(path);
		let relatedBudget = Math.min(budget, 120_000);
		for (const path of wanted) {
			if (related.length >= 20) break;
			if (changed.has(path) || isSkippedFile(path) || isSecretFile(path)) continue;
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
