/**
 * Team learnings: rules collaborators teach the reviewer with /learn. They
 * live in one issue the bot opens, so the team can read, edit, or delete
 * them like any other text, and only people who can edit issues can change them.
 */

export const LEARNINGS_LABEL = "code-review-learnings";
export const LEARNINGS_MARKER = "<!-- code-review:learnings -->";
export const LEARNINGS_TITLE = "AI reviewer learnings";
/** Most rules sent with a review. */
export const MAX_LEARNINGS = 100;

const INTRO = [
	"Rules the AI reviewer follows in every review of this repository.",
	"",
	"Add one with `/learn <rule>` in a pull request comment. Edit or delete lines here to change them. Only lines that start with `- ` count.",
	"",
];

/** The rules in a learnings issue body, without who added them. */
export function parseLearnings(body: string | null | undefined): string[] {
	if (!body) return [];
	return body
		.split("\n")
		.filter((line) => line.startsWith("- "))
		.map((line) =>
			line
				.slice(2)
				.replace(/<!--[\s\S]*?-->/g, "")
				.trim(),
		)
		.filter(Boolean)
		.slice(0, MAX_LEARNINGS);
}

export function learningsBody(lines: string[] = []): string {
	return [LEARNINGS_MARKER, ...INTRO, ...lines].join("\n");
}

/** The issue body with a rule added at the end; who added it is kept in a hidden comment. */
export function addLearning(body: string | null | undefined, rule: string, author: string, pull: number): string {
	const text = rule.replace(/\s+/g, " ").trim();
	const base = body?.includes(LEARNINGS_MARKER) ? body.replace(/\s+$/, "") : learningsBody().replace(/\s+$/, "");
	return `${base}\n- ${text} <!-- added by @${author} in #${pull} -->\n`;
}
