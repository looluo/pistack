#!/usr/bin/env bash
# Smoke the three Upstream scripts from the build tree under Git Bash (ticket #9): each must
# exit 0. What CI's windows job runs; `npm run smoke:scripts` runs this same file.
#
#   tools/ci/smoke-scripts.sh [<build dir>]        default: build
#
#   log.sh             appends TSV rows to a scratch log; a wrong argument count exits 1
#   worktree-audit.sh  --help, then a real audit of a throwaway repo with one extra worktree
#                      and a scratch agent dir whose sessions dir names that worktree
#   watch-pr           bootstraps its dependencies with bun (network on a cold cache), then --help
#
# Never touches the real ~/.pi/agent: PI_CODING_AGENT_DIR points into a scratch directory, and
# gh is only asked about a repo that has no remote, so it answers "none" without the network.
# Needs: bash, git, awk, sed, tr, stat, date, du, jq, rg, gh, bun.
set -euo pipefail

build="${1:-build}"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT

step() { printf '\nsmoke: %s\n' "$*"; }
die() { printf 'smoke: FAIL %s\n' "$*" >&2; exit 1; }
script() { [ -f "$1" ] || die "$1 is missing: run \`npm run build\` first"; }

step "log.sh writes a header and two rows, and prefixes cells a spreadsheet would read as formulas"
log="$build/skills/show-me-your-work/scripts/log.sh"
script "$log"
log_file="$scratch/log/decisions.tsv"
"$log" "$log_file" design "pick A" "cheaper" "evidence.md" ok
"$log" "$log_file" build "=SUM(A1)" "$(printf 'tab\there')" "-x" done
# The first column is a UTC timestamp; compare everything after it.
want="$(printf 'phase\tdecision\twhy\tevidence\tresult\ndesign\tpick A\tcheaper\tevidence.md\tok\nbuild\t%s=SUM(A1)\ttab here\t%s-x\tdone' "'" "'")"
got="$(cut -f2- "$log_file")"
[ "$got" = "$want" ] || die "log.sh wrote unexpected rows:
$got"
if "$log" too few args 2>/dev/null; then die "log.sh: a wrong argument count must exit 1"; fi

step "worktree-audit.sh prints its usage"
audit="$build/skills/poteto-mode/scripts/worktree-audit.sh"
script "$audit"
"$audit" --help

step "worktree-audit.sh audits a repo with one extra worktree and dates the chat that worked in it"
repo="$scratch/repo"
git init -q -b main "$repo"
git -C "$repo" -c user.name=smoke -c user.email=smoke@example.invalid -c commit.gpgsign=false commit -q --allow-empty -m "smoke"
git -C "$repo" worktree add -q -b feature "$scratch/repo-wt/extra" main
echo scratch > "$scratch/repo-wt/extra/untracked.txt"

# Paths as git prints them (a drive path on Windows), not as this shell spells them.
worktrees="$(git -C "$repo" worktree list --porcelain | awk '/^worktree /{print $2}')"
main_wt="$(printf '%s\n' "$worktrees" | head -n 1)"
wt="$(printf '%s\n' "$worktrees" | tail -n 1)"

# One chat that worked in that worktree, where the bridge's session-dir rule puts it: the main
# worktree's path without its leading separator, every / \ : changed to -, wrapped in --.
export PI_CODING_AGENT_DIR="$scratch/agent"
slug="$(printf '%s' "$main_wt" | sed 's#^[\\/]##' | tr '/\\:' '-')"
sessions="$PI_CODING_AGENT_DIR/sessions/--$slug--"
mkdir -p "$sessions"
printf '{"type":"session","cwd":"%s/"}\n' "$wt" > "$sessions/2026-01-01T00-00-00_00000000-0000-0000-0000-000000000000.jsonl"

"$audit" -b main "$repo" > "$scratch/audit.tsv"
cat "$scratch/audit.tsv"
# One row after "# base: …" and the header.
row="$(tail -n +3 "$scratch/audit.tsv")"
[ "$(printf '%s\n' "$row" | wc -l)" -eq 1 ] || die "worktree-audit.sh listed $(printf '%s\n' "$row" | wc -l) worktrees, expected 1"
IFS=$'\t' read -r size age merged dirty remote pr last bucket path <<< "$row"
[ "$path" = "$wt" ] && [ "$dirty" = "scratch:1" ] && [ "$merged" = "YES" ] || die "unexpected row: $row"
case "$last" in
	[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]) ;;
	*) die "LAST_CHAT is '$last': the sessions dir was not read for $wt" ;;
esac

step "watch-pr bootstraps its dependencies and prints its usage"
watch_pr="$build/skills/poteto-mode/scripts/watch-pr/watch-pr"
script "$watch_pr"
"$watch_pr" --help > "$scratch/watch-pr.txt"
grep -q '^Usage: watch-pr' "$scratch/watch-pr.txt" || die "watch-pr --help printed no usage"
head -n 4 "$scratch/watch-pr.txt"

printf '\nsmoke: ok — log.sh, worktree-audit.sh, watch-pr all exited 0\n'
