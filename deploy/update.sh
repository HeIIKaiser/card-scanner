#!/usr/bin/env bash
# Update the scanner to the latest version (run on the server):
#
#   cd ~/apps/card-scanner && bash deploy/update.sh
#
# Scans and photos live in the phone's browser, so an update never touches them.
set -euo pipefail

main() {
    cd "$(dirname "$0")/.."
    local branch="${BRANCH:-main}" before after

    if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
        echo "!! Files were changed on the server. Nothing was updated:" >&2
        git status --short --untracked-files=no >&2
        echo "!! To drop those changes: git checkout -- . and run the update again." >&2
        exit 1
    fi

    before="$(git rev-parse HEAD)"
    echo "== Download $branch"
    git fetch origin "$branch"
    git merge --ff-only FETCH_HEAD
    after="$(git rev-parse HEAD)"

    if [ "$before" = "$after" ]; then
        echo "== Already up to date: $(git log -1 --format='%h %s')"
    else
        echo "== What is new"
        git log --format='   %h %s' "$before..$after"
        echo "== Done. Reload the page on the phone."
    fi
}

# Read the whole script before running it, because the update can replace this file.
main "$@"
exit
