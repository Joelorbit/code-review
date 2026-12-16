/** Minimal GitHub REST client for the calls this action needs. */

const API = process.env.GITHUB_API_URL ?? "https://api.github.com";

export interface PullRequest {
	number: number;
	title: string;
	body: string | null;
	draft: boolean;
	user: { login: string };
	head: { sha: string; repo: { full_name: string } | null };
	base: { ref: string; repo: { full_name: string } };
}

export interface ChangedFile {
	filename: string;
	status: string;
	additions: number;
	deletions: number;
	patch?: string;
}

export interface ReviewComment {
	path: string;
	line: number;
	side: "RIGHT";
	start_line?: number;
	start_side?: "RIGHT";
	body: string;
}

export interface Issue {
	number: number;
	title: string;
	body: string | null;
	pull_request?: unknown;
}

export interface IssueComment {
	id: number;
	body: string | null;
	user: { login: string; type: string } | null;
}

export interface InlineComment {
	id: number;
	body: string;
	path: string;
	line: number | null;
	diff_hunk: string;
	in_reply_to_id?: number;
	user: { login: string } | null;
}

export interface WorkflowRun {
	id: number;
	name: string | null;
	path: string;
	status: string | null;
	html_url: string;
}

export type ReviewEvent = "APPROVE" | "REQUEST_CHANGES" | "COMMENT";

/** GitHub refuses comment and review bodies longer than 65,536 characters. */
const MAX_BODY = 65_536;

/** A body GitHub accepts: too long, it is cut with a note, keeping any trailing state comment. */
export function fitBody(body: string, max = MAX_BODY): string {
	if (body.length <= max) return body;
	const state = /\n<!-- code-review:state .*? -->$/s.exec(body)?.[0] ?? "";
	const note = "\n\n_(Cut to fit GitHub's comment size limit.)_";
	return body.slice(0, max - note.length - state.length) + note + state;
}

export class GitHub {
	constructor(
		private readonly token: string,
		readonly repo: string,
	) {}

	private async send(path: string, init: RequestInit = {}): Promise<Response> {
		const response = await fetch(`${API}${path}`, {
			...init,
			headers: {
				Accept: "application/vnd.github+json",
				Authorization: `Bearer ${this.token}`,
				"X-GitHub-Api-Version": "2022-11-28",
				...(init.body ? { "Content-Type": "application/json" } : {}),
				...init.headers,
			},
		});
		if (!response.ok) {
			const detail = (await response.text()).slice(0, 500);
			throw new GitHubError(response.status, `${init.method ?? "GET"} ${path}: ${detail}`);
		}
		return response;
	}

	private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
		const response = await this.send(path, init);
		return (response.status === 204 ? undefined : await response.json()) as T;
	}

	/** Every page of a list endpoint, up to maxPages pages of 100. */
	private async paginate<T>(path: string, maxPages = 30): Promise<T[]> {
		const items: T[] = [];
		const separator = path.includes("?") ? "&" : "?";
		for (let page = 1; page <= maxPages; page += 1) {
			const batch = await this.request<T[]>(`${path}${separator}per_page=100&page=${page}`);
			items.push(...batch);
			if (batch.length < 100) break;
		}
		return items;
	}

	pullRequest(number: number): Promise<PullRequest> {
		return this.request(`/repos/${this.repo}/pulls/${number}`);
	}

	/** GitHub lists at most 3,000 files for a pull request. */
	changedFiles(number: number): Promise<ChangedFile[]> {
		return this.paginate(`/repos/${this.repo}/pulls/${number}/files`);
	}

	/** File text at a commit, or null when it does not exist there. */
	async fileAt(path: string, ref: string, repo = this.repo): Promise<string | null> {
		try {
			const encoded = path.split("/").map(encodeURIComponent).join("/");
			const response = await this.send(`/repos/${repo}/contents/${encoded}?ref=${encodeURIComponent(ref)}`, {
				headers: { Accept: "application/vnd.github.raw+json" },
			});
			return await response.text();
		} catch (error) {
			if (error instanceof GitHubError && error.status === 404) return null;
			throw error;
		}
	}

	/** Every file path at a commit. */
	async tree(sha: string, repo = this.repo): Promise<string[]> {
		const result = await this.request<{ tree: { path: string; type: string }[] }>(
			`/repos/${repo}/git/trees/${sha}?recursive=1`,
		);
		return result.tree.filter((entry) => entry.type === "blob").map((entry) => entry.path);
	}

	/** An issue, or null when it does not exist or cannot be read. */
	async issue(number: number): Promise<Issue | null> {
		try {
			return await this.request<Issue>(`/repos/${this.repo}/issues/${number}`);
		} catch (error) {
			if (error instanceof GitHubError && (error.status === 404 || error.status === 410)) return null;
			throw error;
		}
	}

	issueComments(number: number): Promise<IssueComment[]> {
		return this.paginate(`/repos/${this.repo}/issues/${number}/comments`, 10);
	}

	async createIssueComment(number: number, body: string): Promise<void> {
		await this.request(`/repos/${this.repo}/issues/${number}/comments`, {
			method: "POST",
			body: JSON.stringify({ body: fitBody(body) }),
		});
	}

	async updateIssueComment(id: number, body: string): Promise<void> {
		await this.request(`/repos/${this.repo}/issues/comments/${id}`, {
			method: "PATCH",
			body: JSON.stringify({ body: fitBody(body) }),
		});
	}

	inlineComments(number: number): Promise<InlineComment[]> {
		return this.paginate(`/repos/${this.repo}/pulls/${number}/comments`, 10);
	}

	async replyToInlineComment(number: number, commentId: number, body: string): Promise<void> {
		await this.request(`/repos/${this.repo}/pulls/${number}/comments/${commentId}/replies`, {
			method: "POST",
			body: JSON.stringify({ body: fitBody(body) }),
		});
	}

	/** Pull request workflow runs for a commit, newest first. */
	async workflowRuns(headSha: string): Promise<WorkflowRun[]> {
		const result = await this.request<{ workflow_runs: WorkflowRun[] }>(
			`/repos/${this.repo}/actions/runs?head_sha=${encodeURIComponent(headSha)}&event=pull_request&per_page=50`,
		);
		return result.workflow_runs;
	}

	/** Jobs of a workflow run's latest attempt. */
	async runJobs(runId: number): Promise<{ name: string }[]> {
		const result = await this.request<{ jobs: { name: string }[] }>(
			`/repos/${this.repo}/actions/runs/${runId}/jobs?per_page=100`,
		);
		return result.jobs;
	}

	async rerunWorkflow(runId: number): Promise<void> {
		await this.request(`/repos/${this.repo}/actions/runs/${runId}/rerun`, { method: "POST" });
	}

	/** Add an emoji reaction to a comment, as a quick "seen". */
	async react(commentId: number, inline: boolean, content: "eyes" | "rocket" | "+1"): Promise<void> {
		const kind = inline ? "pulls" : "issues";
		await this.request(`/repos/${this.repo}/${kind}/comments/${commentId}/reactions`, {
			method: "POST",
			body: JSON.stringify({ content }),
		});
	}

	async createReview(
		number: number,
		commitId: string,
		event: ReviewEvent,
		body: string,
		comments: ReviewComment[],
	): Promise<void> {
		await this.request(`/repos/${this.repo}/pulls/${number}/reviews`, {
			method: "POST",
			body: JSON.stringify({
				commit_id: commitId,
				event,
				body: fitBody(body),
				comments: comments.map((c) => ({ ...c, body: fitBody(c.body) })),
			}),
		});
	}
}

export class GitHubError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(`GitHub API ${status}: ${message}`);
	}
}
