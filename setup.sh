#!/usr/bin/env bash
# Install the AI pull request reviewer in the GitHub repository you are in.
#
#   bash <(curl -fsSL https://raw.githubusercontent.com/Joelorbit/code-review/v2/setup.sh)
#
# Options: --provider gemini|groq|anthropic   --repo OWNER/REPO   --yes (no questions)
#
# It stores the API key as a repository secret, lets workflows approve pull
# requests, and writes .github/workflows/ai-review.yml, ai-chat.yml, and a rules
# file. You commit and push the files yourself.

# Everything runs inside main, so a piped script is read in full before any
# prompt takes over standard input.
main() {
	set -euo pipefail
	local ref="${CODE_REVIEW_REF:-v2}"
	local raw="https://raw.githubusercontent.com/Joelorbit/code-review/${ref}/examples"
	local provider="" repo="" yes=0

	while [ $# -gt 0 ]; do
		case "$1" in
		--provider) provider="${2:-}"; shift 2 ;;
		--repo) repo="${2:-}"; shift 2 ;;
		--yes | -y) yes=1; shift ;;
		-h | --help) sed -n '2,10p' "$0" 2>/dev/null || true; return 0 ;;
		*) die "Unknown option: $1" ;;
		esac
	done

	if [ ! -t 0 ] && (exec </dev/tty) 2>/dev/null; then exec </dev/tty; fi

	command -v gh >/dev/null || die "Install the GitHub CLI first: https://cli.github.com"
	command -v git >/dev/null || die "Install git first."
	gh auth status >/dev/null 2>&1 || die "Sign in to GitHub first: gh auth login"
	local root
	root="$(git rev-parse --show-toplevel 2>/dev/null)" || die "Run this inside your repository's folder."
	cd "$root"
	[ -n "$repo" ] || repo="$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null)" ||
		die "Could not tell which GitHub repository this is. Pass --repo OWNER/REPO."

	step "Setting up the AI reviewer for ${repo}"

	if [ -z "$provider" ]; then
		if [ "$yes" = 1 ]; then
			provider=gemini
		else
			echo "Which AI should review?"
			echo "  1) Gemini: free, no card needed, large limits (recommended)"
			echo "  2) Groq: free, very fast; the free tier fits small pull requests"
			echo "  3) Claude: paid Anthropic API key, deepest reviews"
			local choice
			read -r -p "Choose 1, 2, or 3 [1]: " choice
			case "${choice:-1}" in 2) provider=groq ;; 3) provider=anthropic ;; *) provider=gemini ;; esac
		fi
	fi
	case "$provider" in
	gemini) secret=GEMINI_API_KEY; key_url="https://aistudio.google.com/apikey" ;;
	groq) secret=GROQ_API_KEY; key_url="https://console.groq.com/keys" ;;
	anthropic) secret=ANTHROPIC_API_KEY; key_url="https://console.anthropic.com/settings/keys" ;;
	*) die "--provider must be gemini, groq, or anthropic." ;;
	esac

	# 1. The API key, stored as a secret. It never touches disk or the command line.
	if gh secret list -R "$repo" 2>/dev/null | awk '{print $1}' | grep -qx "$secret"; then
		ok "Secret ${secret} is already set."
	elif [ -n "${!secret:-}" ]; then
		printf '%s' "${!secret}" | gh secret set "$secret" -R "$repo"
		ok "Stored ${secret} from your environment."
	else
		echo "Create a key at ${key_url}"
		local key
		read -r -s -p "Paste your ${secret} (hidden): " key
		echo
		[ -n "$key" ] || die "No key entered."
		printf '%s' "$key" | gh secret set "$secret" -R "$repo"
		ok "Stored ${secret}."
	fi

	# 2. Let the workflow approve pull requests.
	if gh api -X PUT "repos/${repo}/actions/permissions/workflow" \
		-f default_workflow_permissions=read -F can_approve_pull_request_reviews=true >/dev/null 2>&1; then
		ok "Workflows may approve pull requests."
	else
		warn "Could not change workflow permissions (an admin must do it, or the organization blocks it)."
		warn "Without it the reviewer comments instead of approving; the ai-review check still passes or fails."
	fi

	# 3. Workflow and rules files.
	mkdir -p .github/workflows
	fetch "${raw}/ai-review.yml" .github/workflows/ai-review.yml
	fetch "${raw}/ai-chat.yml" .github/workflows/ai-chat.yml
	if [ "$provider" != gemini ]; then
		local f text
		local from='          api-key: ${{ secrets.GEMINI_API_KEY }}'
		local to="          provider: ${provider}"$'\n'"          api-key: \${{ secrets.${secret} }}"
		for f in .github/workflows/ai-review.yml .github/workflows/ai-chat.yml; do
			text="$(<"$f")"
			printf '%s\n' "${text//"$from"/"$to"}" >"$f"
		done
	fi
	if [ -f .github/code-review.md ]; then
		ok "Kept your existing .github/code-review.md."
	else
		fetch "${raw}/code-review.md" .github/code-review.md
	fi

	local branch
	branch="$(gh repo view "$repo" --json defaultBranchRef -q .defaultBranchRef.name 2>/dev/null || echo main)"
	step "Done. Next:"
	cat <<EOF
  1. Edit .github/code-review.md with your project's rules (optional, but it makes reviews much sharper).
  2. Commit and push:
       git add .github && git commit -m "ci: add AI code review" && git push
  3. Make the review block bad merges: https://github.com/${repo}/settings/branches
     protect "${branch}" and add "ai-review" as a required status check.

Then open a pull request. Comment /help on it to see the commands.
EOF
}

fetch() {
	if [ -f "$2" ] && ! cmp -s <(curl -fsSL "$1") "$2"; then
		warn "$2 exists and differs; left unchanged. Compare it with $1"
		return 0
	fi
	curl -fsSL "$1" -o "$2" || die "Could not download $1"
	ok "Wrote $2"
}

step() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok() { printf '  \033[32m✔\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*" >&2; }
die() {
	printf '\033[31merror:\033[0m %s\n' "$*" >&2
	exit 1
}

main "$@"
