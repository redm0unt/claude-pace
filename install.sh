#!/usr/bin/env bash
# claude-pace installer.
#
#   ./install.sh                      install with defaults
#   ./install.sh --lang=ru --email=short
#                                     pass any pace.mjs option through
#   ./install.sh --uninstall          restore the previous status line
#
# Everything it touches: ~/.claude/pace/ (the script) and the statusLine key in
# ~/.claude/settings.json. The previous settings.json is always backed up first.

set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
PACE_DIR="$DEST/pace"
SETTINGS="$DEST/settings.json"

UNINSTALL=0
PASSTHROUGH=()
for arg in "$@"; do
  case "$arg" in
    --uninstall) UNINSTALL=1 ;;
    -h|--help) sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's|^# \{0,1\}||'; exit 0 ;;
    *) PASSTHROUGH+=("$arg") ;;
  esac
done

command -v node >/dev/null 2>&1 || {
  echo "claude-pace needs Node.js 18 or newer, but 'node' is not on PATH." >&2
  exit 1
}
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "claude-pace needs Node.js 18 or newer; found $(node --version)." >&2
  exit 1
fi

mkdir -p "$DEST"
[ -f "$SETTINGS" ] || echo '{}' > "$SETTINGS"
BACKUP="$SETTINGS.backup-$(date +%Y%m%d-%H%M%S)"
# Two runs inside the same second must not overwrite each other's backup: the
# first one holds the status line that was there before us.
n=1
while [ -e "$BACKUP" ]; do BACKUP="$SETTINGS.backup-$(date +%Y%m%d-%H%M%S)-$n"; n=$((n + 1)); done
cp "$SETTINGS" "$BACKUP"

if [ "$UNINSTALL" = "1" ]; then
  node -e '
    const fs = require("fs");
    const p = process.argv[1];
    const s = JSON.parse(fs.readFileSync(p, "utf8"));
    delete s.statusLine;
    fs.writeFileSync(p, JSON.stringify(s, null, 2) + "\n");
  ' "$SETTINGS"
  # The state file holds the day anchor. Keeping it means a reinstall does not
  # start over with a "≥" lower bound until the next midnight.
  rm -f "$PACE_DIR/pace.mjs"
  rmdir "$PACE_DIR" 2>/dev/null || true
  echo "claude-pace removed. settings.json backed up to $BACKUP"
  if [ -f "$PACE_DIR/state.json" ]; then
    echo "Kept $PACE_DIR/state.json so a reinstall resumes today's count. Delete it to start clean."
  fi
  exit 0
fi

mkdir -p "$PACE_DIR"
cp "$SRC/pace.mjs" "$PACE_DIR/pace.mjs"
chmod +x "$PACE_DIR/pace.mjs"

COMMAND="node $PACE_DIR/pace.mjs"
for arg in ${PASSTHROUGH+"${PASSTHROUGH[@]}"}; do
  COMMAND="$COMMAND $arg"
done

# refreshInterval matters: without it the status line only re-renders on events
# (a message, a model change), so the countdowns and the burn rate go stale
# while you read them.
node -e '
  const fs = require("fs");
  const [p, command] = process.argv.slice(1);
  const s = JSON.parse(fs.readFileSync(p, "utf8"));
  const previous = s.statusLine;
  s.statusLine = { type: "command", command, padding: 0, refreshInterval: 30 };
  fs.writeFileSync(p, JSON.stringify(s, null, 2) + "\n");
  if (previous && previous.command && !String(previous.command).includes("pace.mjs")) {
    console.log("Replaced status line: " + previous.command);
  }
' "$SETTINGS" "$COMMAND"

echo "claude-pace installed."
echo "  script    $PACE_DIR/pace.mjs"
echo "  command   $COMMAND"
echo "  settings  $SETTINGS (backup: $BACKUP)"
echo
echo "Open a new Claude Code session to see it. Preview it right now with:"
echo "  node $SRC/preview.mjs"
