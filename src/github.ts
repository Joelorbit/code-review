/** Minimal GitHub REST client for the calls this action needs. */

const API = process.env.GITHUB_API_URL ?? "https://api.github.com";
/** GitHub Enterprise Server serves GraphQL at /api/graphql, next to /api/v3. */
const GRAPHQL = process.env.GITHUB_GRAPHQL_URL ?? `${API.replace(/\/v3\/?$/, "").replace(/\/+$/, "")}/graphql`;

export interface PullRequest {
	number: number;
	title: string;
	body: string | null;
	draft: boolean;
	state?: string;
	html_url: string;
	user: { login: string };
	head: { sha: string; ref: string; repo: { full_name: string } | null };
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
	html_url?: string;
	user?: { login: string } | null;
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

/** A line comment thread on a pull request, from the GraphQL API. */
export interface ReviewThread {
	/** GraphQL node id, used to resolve the thread. */
	id: string;
	isResolved: boolean;
	/** The lines it was left on changed in a later commit. */
	isOutdated: boolean;
	path: string;
	line: number | null;
	comments: { id: number; body: string; author: string; url: string }[];
}

export interface CheckOutput {
	title: string;
	summary: string;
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

	/** A GraphQL query or mutation; GraphQL errors arrive with status 200, so they are thrown here. */
	async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
		const response = await fetch(GRAPHQL, {
			method: "POST",
			headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ query, variables }),
		});
		const text = await response.text();
		if (!response.ok) throw new GitHubError(response.status, `POST /graphql: ${text.slice(0, 500)}`);
		const json = JSON.parse(text) as { data?: T; errors?: { message: string; type?: string }[] };
		if (json.errors?.length) {
			const forbidden = json.errors.some((e) => e.type === "FORBIDDEN" || /not accessible|permission/i.test(e.message));
			throw new GitHubError(forbidden ? 403 : 422, `POST /graphql: ${json.errors.map((e) => e.message).join("; ")}`);
		}
		return json.data as T;
	}

	/** Every line comment thread of a pull request, up to 1,000. */
	async reviewThreads(number: number): Promise<ReviewThread[]> {
		const [owner, name] = this.repo.split("/");
		const threads: ReviewThread[] = [];
		let cursor: string | null = null;
		for (let page = 0; page < 10; page++) {
			const data: {
				repository: {
					pullRequest: {
						reviewThreads: {
							nodes: {
								id: string;
								isResolved: boolean;
								isOutdated: boolean;
								path: string;
								line: number | null;
								comments: {
									nodes: { databaseId: number; body: string; url: string; author: { login: string } | null }[];
								};
							}[];
							pageInfo: { hasNextPage: boolean; endCursor: string | null };
						};
					} | null;
				} | null;
			} = await this.graphql(
				`query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
					repository(owner: $owner, name: $name) {
						pullRequest(number: $number) {
							reviewThreads(first: 100, after: $cursor) {
								nodes {
									id isResolved isOutdated path line
									comments(first: 50) { nodes { databaseId body url author { login } } }
								}
								pageInfo { hasNextPage endCursor }
							}
						}
					}
				}`,
				{ owner, name, number, cursor },
			);
			const connection = data.repository?.pullRequest?.reviewThreads;
			if (!connection) break;
			for (const node of connection.nodes) {
				threads.push({
					id: node.id,
					isResolved: node.isResolved,
					isOutdated: node.isOutdated,
					path: node.path,
					line: node.line,
					comments: node.comments.nodes.map((c) => ({
						id: c.databaseId,
						body: c.body,
						author: c.author?.login ?? "",
						url: c.url,
					})),
				});
			}
			if (!connection.pageInfo.hasNextPage) break;
			cursor = connection.pageInfo.endCursor;
		}
		return threads;
	}

	async resolveThread(threadId: string): Promise<void> {
		await this.graphql(
			"mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id isResolved } } }",
			{ id: threadId },
		);
	}

	/** Create a label; one that already exists is fine. */
	async ensureLabel(name: string, color: string, description: string): Promise<void> {
		try {
			await this.request(`/repos/${this.repo}/labels`, {
				method: "POST",
				body: JSON.stringify({ name, color, description }),
			});
		} catch (error) {
			if (!(error instanceof GitHubError) || error.status !== 422) throw error;
		}
	}

	/** Open issues with a label, newest first. */
	issuesWithLabel(label: string): Promise<Issue[]> {
		return this.paginate(`/repos/${this.repo}/issues?labels=${encodeURIComponent(label)}&state=open`, 3);
	}

	createIssue(title: string, body: string, labels: string[]): Promise<Issue> {
		return this.request(`/repos/${this.repo}/issues`, {
			method: "POST",
			body: JSON.stringify({ title, body: fitBody(body), labels }),
		});
	}

	async updateIssueBody(number: number, body: string): Promise<void> {
		await this.request(`/repos/${this.repo}/issues/${number}`, {
			method: "PATCH",
			body: JSON.stringify({ body: fitBody(body) }),
		});
	}

	/** Start a check run on a commit; returns its id. */
	async createCheckRun(name: string, headSha: string, output: CheckOutput): Promise<number> {
		const run = await this.request<{ id: number }>(`/repos/${this.repo}/check-runs`, {
			method: "POST",
			body: JSON.stringify({ name, head_sha: headSha, status: "in_progress", output: checkOutput(output) }),
		});
		return run.id;
	}

	async completeCheckRun(
		id: number,
		conclusion: "success" | "failure" | "neutral",
		output: CheckOutput,
		detailsUrl?: string,
	): Promise<void> {
		await this.request(`/repos/${this.repo}/check-runs/${id}`, {
			method: "PATCH",
			body: JSON.stringify({
				status: "completed",
				conclusion,
				output: checkOutput(output),
				...(detailsUrl ? { details_url: detailsUrl } : {}),
			}),
		});
	}

	/** Open pull requests whose head is owner:branch. */
	pullsByHead(owner: string, branch: string): Promise<PullRequest[]> {
		return this.paginate(`/repos/${this.repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`, 2);
	}

	openPulls(): Promise<PullRequest[]> {
		return this.paginate(`/repos/${this.repo}/pulls?state=open`, 5);
	}

	/**
	 * Commit files on top of a commit and point a branch at the result. A
	 * branch that already exists is moved; it only ever holds generated files.
	 */
	async commitFiles(
		branch: string,
		parent: string,
		message: string,
		files: { path: string; content: string }[],
	): Promise<string> {
		const base = await this.request<{ tree: { sha: string } }>(`/repos/${this.repo}/git/commits/${parent}`);
		const tree = await this.request<{ sha: string }>(`/repos/${this.repo}/git/trees`, {
			method: "POST",
			body: JSON.stringify({
				base_tree: base.tree.sha,
				tree: files.map((f) => ({ path: f.path, mode: "100644", type: "blob", content: f.content })),
			}),
		});
		const commit = await this.request<{ sha: string }>(`/repos/${this.repo}/git/commits`, {
			method: "POST",
			body: JSON.stringify({ message, tree: tree.sha, parents: [parent] }),
		});
		try {
			await this.request(`/repos/${this.repo}/git/refs`, {
				method: "POST",
				body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commit.sha }),
			});
		} catch (error) {
			if (!(error instanceof GitHubError) || error.status !== 422) throw error;
			await this.request(`/repos/${this.repo}/git/refs/heads/${branch}`, {
				method: "PATCH",
				body: JSON.stringify({ sha: commit.sha, force: true }),
			});
		}
		return commit.sha;
	}

	createPullRequest(title: string, body: string, head: string, base: string): Promise<PullRequest> {
		return this.request(`/repos/${this.repo}/pulls`, {
			method: "POST",
			body: JSON.stringify({ title, body: fitBody(body), head, base }),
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

/** Check run text has its own limit of 65,535 characters. */
function checkOutput(output: CheckOutput): CheckOutput {
	return { title: output.title.slice(0, 250), summary: fitBody(output.summary, 65_000) };
}

export class GitHubError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(`GitHub API ${status}: ${message}`);
	}
}
