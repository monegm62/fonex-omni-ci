#!/usr/bin/env bash
# Does the running version keep working while, and after, the database gets the changes of a newer one?
#   migration-kind.sh <repository> <running commit> <new commit>
# First line: "none" (no new migration), "add" (each does only what migration-adds.pl knows to be harmless) or "stop".
# Then the reasons for "stop".
set -euo pipefail
repo=$1 old=$2 new=$3

files=$(git --git-dir="$repo" diff --no-renames --diff-filter=A --name-only "$old" "$new" -- \
  ':(glob)**/migrate/*' ':(glob)**/migrations/*' ':(glob)**/alembic/versions/*' ':(exclude,glob)**/spec/**' ':(exclude,glob)**/tests/**')
[ -n "$files" ] || { echo none; exit 0; }
reasons=""
while IFS= read -r file; do
  why=$(git --git-dir="$repo" show "$new:$file" | perl "$(dirname "$0")/migration-adds.pl" "$file") || why="it could not be read"
  [ -z "$why" ] || reasons="$reasons${file##*/}: $why"$'\n'
done <<<"$files"
if [ -n "$reasons" ]; then printf 'stop\n%s' "$reasons"; else echo add; fi
