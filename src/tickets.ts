/**
 * Issues from Jira and Linear, linked by keys such as ENG-123 in the pull
 * request title, description, or branch name. Both are optional; a key that
 * does not exist is skipped without a fuss.
 */
import type { LinkedIssue } from "./review.js";

export interface TicketConfig {
	/** Jira site, such as https://acme.atlassian.net. */
	jiraUrl: string;
	/** Jira Cloud account email; leave empty to send a Data Center personal access token as a bearer token. */
	jiraEmail: string;
	jiraToken: string;
	linearKey: string;
}

const LIMIT = 8000;

async function getJson(url: string, init: RequestInit): Promise<unknown | null> {
	try {
		const response = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
		if (!response.ok) {
			if (response.status !== 404)
				console.log(`::warning::${new URL(url).host} answered ${response.status} for a linked issue.`);
			return null;
		}
		return await response.json();
	} catch (error) {
		console.log(`::warning::Could not read a linked issue: ${error instanceof Error ? error.message : error}`);
		return null;
	}
}

export async function jiraIssue(key: string, config: TicketConfig, closes: boolean): Promise<LinkedIssue | null> {
	const base = config.jiraUrl.replace(/\/+$/, "");
	const auth = config.jiraEmail
		? `Basic ${Buffer.from(`${config.jiraEmail}:${config.jiraToken}`).toString("base64")}`
		: `Bearer ${config.jiraToken}`;
	const json = (await getJson(`${base}/rest/api/2/issue/${encodeURIComponent(key)}?fields=summary,description`, {
		headers: { Authorization: auth, Accept: "application/json" },
	})) as { key?: string; fields?: { summary?: string; description?: string | null } } | null;
	if (!json?.fields?.summary) return null;
	return {
		ref: json.key ?? key,
		title: json.fields.summary,
		body: (json.fields.description ?? "").slice(0, LIMIT),
		closes,
		url: `${base}/browse/${json.key ?? key}`,
	};
}

export async function linearIssue(key: string, apiKey: string, closes: boolean): Promise<LinkedIssue | null> {
	const json = (await getJson("https://api.linear.app/graphql", {
		method: "POST",
		// Personal API keys go without "Bearer"; OAuth tokens with it.
		headers: { Authorization: apiKey, "Content-Type": "application/json" },
		body: JSON.stringify({
			query: "query($id: String!) { issue(id: $id) { identifier title description url } }",
			variables: { id: key },
		}),
	})) as {
		data?: { issue?: { identifier: string; title: string; description: string | null; url: string } | null };
	} | null;
	const issue = json?.data?.issue;
	if (!issue) return null;
	return {
		ref: issue.identifier,
		title: issue.title,
		body: (issue.description ?? "").slice(0, LIMIT),
		closes,
		url: issue.url,
	};
}

/** The linked tickets that exist, at most `max`, from Linear first and then Jira. */
export async function fetchTickets(
	keys: { key: string; closes: boolean }[],
	config: TicketConfig,
	max = 3,
): Promise<LinkedIssue[]> {
	const jira = Boolean(config.jiraUrl && config.jiraToken);
	if (!jira && !config.linearKey) return [];
	const out: LinkedIssue[] = [];
	// Each key costs a request, and look-alikes such as "BUILD-2" are common: try a few only.
	for (const { key, closes } of keys.slice(0, max + 3)) {
		if (out.length >= max) break;
		const found =
			(config.linearKey ? await linearIssue(key, config.linearKey, closes) : null) ??
			(jira ? await jiraIssue(key, config, closes) : null);
		if (found) out.push(found);
	}
	return out;
}
