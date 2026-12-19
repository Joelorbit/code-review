/**
 * Checks that need no AI: secrets, merge conflict markers, focused tests, and
 * leftover debugger statements on added lines. They are certain, so they run
 * on every review next to the model, and secrets are masked before any text
 * is sent to a provider.
 */
import { createHash } from "node:crypto";
import type { Changed } from "./gather.js";
import type { Finding } from "./review.js";

interface SecretRule {
	name: string;
	pattern: RegExp;
}

/** Well-known key formats. Generic "password = ..." guesses are left to the model: they are too noisy here. */
const SECRET_RULES: SecretRule[] = [
	{ name: "AWS access key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
	{ name: "GitHub token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{60,255})\b/g },
	{ name: "Slack token", pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g },
	{ name: "Stripe live key", pattern: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/g },
	{ name: "Google API key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
	{
		name: "OpenAI API key",
		pattern: /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{40,}|\bsk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}\b/g,
	},
	{ name: "Anthropic API key", pattern: /\bsk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{32,}/g },
	{ name: "OpenRouter API key", pattern: /\bsk-or-v1-[a-f0-9]{64}\b/g },
	{ name: "Groq API key", pattern: /\bgsk_[A-Za-z0-9]{40,}\b/g },
	{ name: "xAI API key", pattern: /\bxai-[A-Za-z0-9]{60,}\b/g },
	{ name: "Hugging Face token", pattern: /\bhf_[A-Za-z0-9]{34,}\b/g },
	{ name: "npm token", pattern: /\bnpm_[A-Za-z0-9]{36}\b/g },
	{ name: "SendGrid API key", pattern: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g },
	{
		name: "private key",
		pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g,
	},
];

/** Values that are examples, not keys. */
const PLACEHOLDER = /EXAMPLE|XXXX|xxxx|0{8}|12345678|your|dummy|placeholder|redacted|sample/i;
/** The conventions of detect-secrets and gitleaks for "this one is fine". */
const ALLOWED = /pragma:\s*allowlist secret|gitleaks:allow/i;

function hash(text: string): string {
	return createHash("sha256").update(text).digest("hex").slice(0, 10);
}

/** The start of a secret, enough to find it, never enough to use it. */
export function maskValue(value: string): string {
	if (value.startsWith("-----BEGIN")) return value;
	return `${value.slice(0, Math.min(8, Math.max(4, Math.floor(value.length / 6))))}…`;
}

interface SecretHit {
	rule: SecretRule;
	value: string;
}

function secretsIn(line: string): SecretHit[] {
	if (ALLOWED.test(line)) return [];
	const hits: SecretHit[] = [];
	for (const rule of SECRET_RULES) {
		for (const match of line.matchAll(rule.pattern)) {
			if (!PLACEHOLDER.test(match[0])) hits.push({ rule, value: match[0] });
		}
	}
	return hits;
}

const KEY_BLOCK =
	/(-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----)([\s\S]*?)(-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----)/g;
const OPEN_KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----(?![\s\S]*-----END [A-Z ]*PRIVATE KEY)/;

function maskBase64(text: string, min: number): string {
	return text.replace(new RegExp(`[A-Za-z0-9+/=]{${min},}`, "g"), (run: string, at: number) =>
		// A "+" after a line's start or a space is the diff's marker for an added line: keep it.
		run.startsWith("+") && (at === 0 || /\s/.test(text.charAt(at - 1))) ? "+[masked]" : "[masked]",
	);
}

/** Private key blocks with their body masked, whole or cut off by the end of a hunk, on many lines or in one JSON string. */
function maskKeyBlocks(text: string): string {
	const masked = text.replace(
		KEY_BLOCK,
		(_match, begin: string, body: string, end: string) => `${begin}${maskBase64(body, 16)}${end}`,
	);
	const open = masked.search(OPEN_KEY_BLOCK);
	return open === -1 ? masked : masked.slice(0, open) + maskBase64(masked.slice(open), 40);
}

/** Text with every recognised secret masked, so it is never sent to a provider. */
export function maskSecrets(text: string): string {
	if (!text) return text;
	return maskKeyBlocks(text)
		.split("\n")
		.map((line) => {
			let out = line;
			for (const hit of secretsIn(line)) {
				if (!hit.value.startsWith("-----BEGIN")) out = out.split(hit.value).join(`${maskValue(hit.value)}[masked]`);
			}
			return out;
		})
		.join("\n");
}

/** Added lines of a patch with their new-file line numbers. */
export function addedLines(patch: string): { line: number; text: string }[] {
	const out: { line: number; text: string }[] = [];
	let line = 0;
	for (const raw of patch.split("\n")) {
		const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
		if (hunk) {
			line = Number(hunk[1]);
			continue;
		}
		if (line === 0 || raw.startsWith("\\")) continue;
		if (raw.startsWith("+")) {
			out.push({ line, text: raw.slice(1) });
			line += 1;
		} else if (!raw.startsWith("-")) {
			line += 1;
		}
	}
	return out;
}

const TEST_FILE = /(^|\/)(__tests__|tests?|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$/;
const JS_FILE = /\.([cm]?[jt]sx?|vue|svelte)$/;
const DOC_FILE = /\.(md|mdx|rst|adoc|txt)$/i;
const FOCUSED = /\b(?:it|test|describe|context|suite)\.only\s*\(|\bf(?:it|describe)\s*\(/;

/** A finding from a built-in check. Its id is stable across pushes, so its line comment is not repeated. */
export interface CheckFinding extends Finding {
	id: string;
}

function finding(
	path: string,
	line: number,
	severity: Finding["severity"],
	category: Finding["category"],
	title: string,
	explanation: string,
	key: string,
): CheckFinding {
	return {
		path,
		start_line: line,
		line,
		severity,
		category,
		title,
		explanation,
		fix: "",
		previous_id: "",
		id: `check-${hash(`${path}\n${key}`)}`,
	};
}

export function builtInChecks(files: Changed[]): CheckFinding[] {
	const out: CheckFinding[] = [];
	for (const file of files) {
		if (!file.patch || file.status === "removed") continue;
		const path = file.filename;
		const added = addedLines(file.patch);
		const seen = new Set<string>();

		for (const { line, text } of added) {
			for (const hit of secretsIn(text)) {
				const key = `secret ${hit.rule.name} ${hash(hit.value)}`;
				if (seen.has(key)) continue;
				seen.add(key);
				out.push(
					finding(
						path,
						line,
						"blocker",
						"security",
						`Possible ${hit.rule.name} in the code`,
						`This line adds what looks like a ${hit.rule.name} (\`${maskValue(hit.value)}\`). Anyone who can read the repository or its history can use it. Revoke it now, even if this pull request is never merged: deleting the line does not remove it from git history. Load it from a secret store or an environment variable instead. If this is a test value, add \`pragma: allowlist secret\` in a comment on the line.`,
						key,
					),
				);
			}
		}

		const markers = added.filter(({ text }) => /^(<{7}|>{7}|\|{7})(?: |$)/.test(text));
		const complete = markers.some((m) => m.text.startsWith("<")) && markers.some((m) => m.text.startsWith(">"));
		if (markers.length > 0 && (!DOC_FILE.test(path) || complete)) {
			const first = markers[0];
			if (first) {
				out.push(
					finding(
						path,
						first.line,
						"blocker",
						"bug",
						"Merge conflict markers left in the file",
						`Line ${first.line} starts with \`${first.text.slice(0, 7)}\`, a marker git writes when a merge conflicts${markers.length > 1 ? `, and ${markers.length - 1} more marker line${markers.length > 2 ? "s" : ""} follow` : ""}. The file will not build or will behave wrongly. Resolve the conflict and delete the markers.`,
						"conflict",
					),
				);
			}
		}

		if (TEST_FILE.test(path) && JS_FILE.test(path)) {
			for (const { line, text } of added) {
				if (!FOCUSED.test(text)) continue;
				out.push(
					finding(
						path,
						line,
						"blocker",
						"tests",
						"Focused test skips the rest of the suite",
						"`.only` (or `fit`/`fdescribe`) makes the test runner skip every other test, so failures elsewhere go unnoticed in CI. Remove the focus before merging.",
						`only ${text.trim()}`,
					),
				);
			}
		}

		const debuggers = added.filter(({ text }) =>
			JS_FILE.test(path)
				? /^\s*debugger\s*;?\s*(\/\/.*)?$/.test(text)
				: /\.py$/.test(path) &&
					/^\s*(breakpoint\(\)|import pdb; ?pdb\.set_trace\(\)|pdb\.set_trace\(\))\s*(#.*)?$/.test(text),
		);
		for (const { line, text } of debuggers) {
			out.push(
				finding(
					path,
					line,
					"suggestion",
					"maintainability",
					"Debugger statement left in",
					"This line stops the program in a debugger when one is attached, and it was probably meant only for local debugging. Remove it.",
					`debugger ${text.trim()}`,
				),
			);
		}
	}
	return out;
}

/**
 * The model's findings plus the built-in ones, which come first. A model
 * finding on the same line and category as a built-in one is the same
 * problem, so it is dropped.
 */
export function mergeChecks<T extends Finding>(findings: T[], checks: CheckFinding[]): (T | CheckFinding)[] {
	const taken = new Set(checks.map((c) => `${c.path}:${c.line}:${c.category}`));
	return [...checks, ...findings.filter((f) => !taken.has(`${f.path}:${f.line}:${f.category}`))];
}
