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
	body: string;
}

export type ReviewEvent = "APPROVE" | "REQUEST_CHANGES" | "COMMENT";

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

	pullRequest(number: number): Promise<PullRequest> {
		return this.request(`/repos/${this.repo}/pulls/${number}`);
	}

	async changedFiles(number: number): Promise<ChangedFile[]> {
		const files: ChangedFile[] = [];
		// GitHub lists at most 3,000 files for a pull request.
		for (let page = 1; page <= 30; page += 1) {
			const batch = await this.request<ChangedFile[]>(
				`/repos/${this.repo}/pulls/${number}/files?per_page=100&page=${page}`,
			);
			files.push(...batch);
			if (batch.length < 100) break;
		}
		return files;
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

	async createReview(
		number: number,
		commitId: string,
		event: ReviewEvent,
		body: string,
		comments: ReviewComment[],
	): Promise<void> {
		await this.request(`/repos/${this.repo}/pulls/${number}/reviews`, {
			method: "POST",
			body: JSON.stringify({ commit_id: commitId, event, body, comments }),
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
