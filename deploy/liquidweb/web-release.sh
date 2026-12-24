#!/usr/bin/env bash
# Builds the browser version of the app and puts it where Caddy serves it
# (docker-compose.yml mounts /srv/nsa/web read-only into the caddy container).
#
#   ./web-release.sh            # build the checkout in /srv/nsa/src and switch to it
#   ./web-release.sh rollback   # put the previous build back (run again to undo)
#   ./web-release.sh status     # which build is being served
#
# Each build is a complete directory under /srv/nsa/web/releases. Caddy reads
# through two links, "current" and "previous", and a link is replaced in one
# step, so a visitor gets all of one build or all of another, never a mixture.
#
# The build runs in Docker (web.Dockerfile), with production settings that
# cannot be changed from here. The values for the privacy notice,
# EXPO_PUBLIC_DATA_CONTROLLER, EXPO_PUBLIC_DPO_CONTACT,
# EXPO_PUBLIC_RETENTION_YEARS and EXPO_PUBLIC_HOSTING_STATEMENT, are read from
# .env beside this script.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="${SRC:-/srv/nsa/src}"
WEB_ROOT="${WEB_ROOT:-/srv/nsa/web}"
KEEP="${KEEP:-5}"   # builds kept on disk, besides the two in use

die() { echo "$*" >&2; exit 1; }

# One NAME=value from .env, read as text (the file is never run as shell code).
setting() {
  [ -f "$HERE/.env" ] || return 0
  sed -n "s/^$1=//p" "$HERE/.env" | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
}

target() { readlink "$WEB_ROOT/$1" 2>/dev/null || true; }

# Replaces a link by renaming a new one over it, which is a single step.
# ("ln -sfn" removes the old link first, leaving a moment with no build.)
# -T on Linux, -h on macOS: rename the link itself, do not move into it.
point() {
  rm -f "$WEB_ROOT/$1.new"
  ln -s "$2" "$WEB_ROOT/$1.new"
  mv -T "$WEB_ROOT/$1.new" "$WEB_ROOT/$1" 2>/dev/null || mv -h "$WEB_ROOT/$1.new" "$WEB_ROOT/$1"
}

release() {
  docker buildx version >/dev/null 2>&1 || die "docker buildx is needed for the build: sudo apt-get install docker-buildx"
  [ -f "$SRC/deploy/liquidweb/web.Dockerfile" ] || die "No source checkout at $SRC (set SRC=...)."
  mkdir -p "$WEB_ROOT/releases" || die "Cannot write to $WEB_ROOT."

  local id commit name value script
  id="$(date -u +%Y%m%dT%H%M%SZ)"
  commit="$(git -C "$SRC" rev-parse --short HEAD 2>/dev/null || true)"
  [ -z "$commit" ] || id="$id-$commit"

  local args=()
  for name in EXPO_PUBLIC_DATA_CONTROLLER EXPO_PUBLIC_DPO_CONTACT EXPO_PUBLIC_RETENTION_YEARS EXPO_PUBLIC_HOSTING_STATEMENT; do
    value="$(setting "$name")"
    if [ -n "$value" ]; then
      args+=(--build-arg "$name=$value")
    else
      echo "Warning: $name is not set in $HERE/.env; its section of the privacy notice will be left out." >&2
    fi
  done

  # Built into a directory no link points to, so nothing unfinished is served.
  local incoming="$WEB_ROOT/releases/.incoming"
  rm -rf "$incoming"
  docker build -f "$SRC/deploy/liquidweb/web.Dockerfile" ${args[@]+"${args[@]}"} \
    --output "type=local,dest=$incoming" "$SRC"

  # The page must name a script, and that script must be in the build.
  script="$(sed -n 's/.*<script src="\([^"]*\)".*/\1/p' "$incoming/index.html" 2>/dev/null | head -n 1)"
  [ -n "$script" ] && [ -s "$incoming$script" ] || die "The build is incomplete. Nothing was changed."

  # Docker creates the directory private to this user; Caddy has to read it.
  chmod 755 "$incoming"
  mv "$incoming" "$WEB_ROOT/releases/$id"
  # "previous" first: the outgoing build must already be the fallback at the
  # moment "current" moves on.
  [ -z "$(target current)" ] || point previous "$(target current)"
  point current "releases/$id"
  prune
  echo "Now serving releases/$id"
}

rollback() {
  local current previous
  current="$(target current)"; previous="$(target previous)"
  [ -n "$previous" ] && [ -s "$WEB_ROOT/$previous/index.html" ] || die "There is no previous build to go back to."
  point previous "$current"
  point current "$previous"
  echo "Now serving $previous (was $current). Run rollback again to undo."
}

# Removes old builds, never the two in use.
prune() {
  local name
  ls -1 "$WEB_ROOT/releases" | sort -r | tail -n "+$((KEEP + 1))" | while read -r name; do
    case "releases/$name" in "$(target current)" | "$(target previous)") continue ;; esac
    rm -rf "$WEB_ROOT/releases/$name"
  done
}

case "${1:-release}" in
  release) release ;;
  rollback) rollback ;;
  status)
    echo "current:  $(target current)"
    echo "previous: $(target previous)"
    ls -1 "$WEB_ROOT/releases" 2>/dev/null | sed 's/^/on disk:  releases\//'
    ;;
  *) die "Usage: $0 [release|rollback|status]" ;;
esac
