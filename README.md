# claude-pace

A status line for [Claude Code](https://claude.com/claude-code) that answers one
question the built-in percentages cannot: **am I on pace to make my rate limits
last?**

A bare "74% of your weekly limit used" is not actionable. 74% on day two is a
problem; 74% on day six is fine. `claude-pace` turns both windows into a pace —
how fast you are burning the 5-hour window, and how much of the weekly limit you
can still spend today without running dry before the reset.

```
Opus 5 (think)  ·  effort:high  ·  myproject
5h  █████░░░░░    51% ×0.7→71% ⟲1h 24m  ·  7d █████████░ 88% ⟲2d 2h  today 16/10%
ctx ██████░░░░  62.0% ⚠>200K   620K/1000K
```

That third field on the weekly bar — `today 16/10%` — is the point of this tool.
You had 10% of the week to spend today. You have spent 16%. At this rate you run
out before the reset.

---

## What each field means

**Line 1 — who and where.** Model (with `fast` / `think` tags), effort level,
output style when it is not the default, vim mode, optionally the active account
email, then the project directory, worktree branch and PR number.

**Line 2 — rate limits.**

| Field | Meaning |
|---|---|
| `5h  █████░░░░░  51%` | share of the 5-hour window consumed |
| `×0.7→71%` | burn rate. `×1.0` is exactly on pace; `→71%` extrapolates where you land at the reset. Colored by the projection, not the speed — what matters is whether you hit the ceiling |
| `⟲1h 24m` | time until this window resets |
| `7d █████████░ 88%` | share of the weekly limit consumed |
| `today 16/10%` | spent today / what you could spend today. See below |

**Line 3 — context window.** Fill percentage, a `⚠>200K` warning when the
conversation crosses the 200K-token pricing tier, and the token counter.

Columns line up across lines on purpose: the reset countdown on line 2 sits
directly above the token counter on line 3, so your eye tracks one column
instead of hunting.

---

## The daily budget

`today 16/10%` is computed like this:

- **The quota** (the `10%`) is the weekly limit remaining at the start of the day
  divided by the number of days until the reset. It needs no history and it stays
  **fixed for the whole day** — a target that drifts as you spend is useless as a
  reference.
- **Today's spend** (the `16%`) needs an anchor: how much of the weekly limit had
  been used when the day began. Claude Code does not report that, so `claude-pace`
  keeps a small state file and works it out itself.

Colors: green below 70% of the quota, amber from 70% to 100%, red above.

### When the number is not certain, it says so

| Rendering | Meaning |
|---|---|
| `today 12/15%` | measured — the start of the day was observed |
| `today ≥7/10%` | lower bound — part of today passed before the first render, so the real number is at least this |
| `today ?/10%` | the state file cannot be written, so today's spend cannot be computed |

The `≥` case only happens on the day you install, and only until the next local
midnight. After that the anchor is the last sample of the previous day, and it is
exact: if the status line never rendered, Claude Code was not running, so nothing
was spent.

One assumption stays, and it is worth knowing: usage from claude.ai in a browser,
from a phone, or from another machine happens without a render here, so it lands
on the day it is first noticed. The weekly bar is always truthful — only the
per-day split can be off.

---

## Install

Requires **Node.js 18+**. No dependencies, no network access, no build step.

```bash
git clone https://github.com/redm0unt/claude-pace.git
cd claude-pace
./install.sh
```

The installer copies `pace.mjs` to `~/.claude/pace/`, backs up
`~/.claude/settings.json`, and sets the `statusLine` key. Every other setting is
left alone. Open a new Claude Code session to see it.

Pass any option straight through:

```bash
./install.sh --lang=ru --email=short
```

To see it before installing anything:

```bash
node preview.mjs          # or: node preview.mjs --lang=ru
```

To remove it:

```bash
./install.sh --uninstall
```

<details>
<summary>Manual install</summary>

Copy `pace.mjs` anywhere and point `~/.claude/settings.json` at it:

```json
{
  "statusLine": {
    "type": "command",
    "command": "node /absolute/path/to/pace.mjs",
    "padding": 0,
    "refreshInterval": 30
  }
}
```

`refreshInterval` matters. Without it the status line only re-renders on events
such as a new message or a model change, so countdowns and the burn rate go stale
while you are reading them.
</details>

<details>
<summary>Updating</summary>

```bash
git pull && ./install.sh
```

`install.sh` copies the script into `~/.claude/pace/`, so a `git pull` alone does
not update the installed copy — re-run the installer.
</details>

---

## Options

Every option is available as a flag on the command in `settings.json` and as an
environment variable. Flags win.

| Flag | Environment | Default | Effect |
|---|---|---|---|
| `--lang=auto\|en\|ru` | `CLAUDE_PACE_LANG` | `auto` | interface language. `auto` reads `LC_ALL` / `LC_MESSAGES` / `LANG` and falls back to English |
| `--email=off\|short\|full` | `CLAUDE_PACE_EMAIL` | `off` | show the signed-in account. `short` prints the local part only |
| `--compact` | `CLAUDE_PACE_COMPACT=1` | off | everything on one line |
| `--basic` | `CLAUDE_PACE_BASIC=1` | off | 16-color palette for terminals without 24-bit color |
| `--state=PATH` | `CLAUDE_PACE_STATE` | `~/.claude/pace/state.json` | where the per-day anchor is stored |
| — | `NO_COLOR` | — | disable color entirely. The bar glyphs stay readable without it |

The account email is **off by default** on purpose: it shows up in every
screenshot and every screen share, and a status line is a bad place to leak one
by surprise. Turn it on with `--email=full` if you juggle several accounts.

## Localization

English and Russian ship in the box. Only labels and time units are
language-dependent — numbers and the symbols (`×`, `→`, `⟲`, `⚠`, `≥`) read the
same everywhere.

```
5h  ██░░░░░░░░    22% ×0.8→79% ⟲3h 36m  ·  7d ███░░░░░░░ 31% ⟲4d  today 4/16%
5ч  ██░░░░░░░░    22% ×0.8→79% ⟲3ч 36м  ·  7д ███░░░░░░░ 31% ⟲4д  сег 4/16%
```

Both languages keep identical column positions, so the layout does not shift when
you switch. Adding a language is one entry in the `STRINGS` table in `pace.mjs`;
pull requests welcome.

---

## What it reads and writes

`claude-pace` starts no child processes and makes no network calls. It touches
exactly three things:

| Path | Access | Why |
|---|---|---|
| stdin | read | the status line payload Claude Code provides |
| `~/.claude.json` | read | `oauthAccount.emailAddress`, only when `--email` is not `off` |
| `~/.claude/pace/state.json` | read/write | ~120 bytes: the weekly window, the calendar day, the limit used at the start of that day, and the last sample |

The state file is written atomically (write to a temp file, then `rename`), so
parallel Claude Code sessions writing at the same moment cannot produce a
half-written file.

## How it degrades

Claude Code renders a status line that throws as a blank line, with no error
anywhere. So every field here is optional and every failure path drops a segment
instead of breaking the line:

- a missing payload field removes its segment;
- an unparseable `resets_at` removes the countdown, the burn rate and the budget;
- a corrupt or unwritable state file falls back to a lower bound or `?`;
- malformed stdin renders nothing at all rather than an error.

The test suite covers these paths explicitly.

## Compatibility

The stdin contract was extracted from the compiled Claude Code binary, version
**2.1.227**. Fields are read defensively, so a newer version that adds fields is
fine and one that renames a field loses that segment rather than the whole line.
`resets_at` is accepted as epoch seconds, epoch milliseconds, or an ISO string.

## Development

```bash
node test.mjs      # 33 black-box tests, no dependencies, no network
node preview.mjs   # render sample scenarios
```

Tests spawn `pace.mjs` with synthetic payloads and assert on the rendered text —
including column alignment, bar edge cases, the budget state machine, and both
languages. They use isolated temporary state files and never touch your real one.

## License

MIT. See [LICENSE](LICENSE).
