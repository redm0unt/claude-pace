# claude-pace

A status line for [Claude Code](https://claude.com/claude-code) that tells you
whether you're on pace to make your rate limits last.

```
Opus 5 (think)  ·  effort:high  ·  myproject
5h  █████░░░░░    51% ×0.7→71% ⟲1h 24m  ·  7d █████████░ 88% ⟲2d 2h  today 16/10%
ctx ██████░░░░  62.0% ⚠>200K   620K/1000K
```

"74% of your weekly limit" means opposite things on day two and day six.
`today 16/10%` doesn't: you had 10% of the week to spend today, you've spent 16%,
and at this rate you run dry before the reset.

## Install

Node 18+. No dependencies, no network calls, no build step.

```bash
git clone https://github.com/redm0unt/claude-pace.git
cd claude-pace && ./install.sh
```

Then open a new Claude Code session. Look before you leap with `node preview.mjs`,
and back out with `./install.sh --uninstall`.

The installer copies `pace.mjs` to `~/.claude/pace/` and sets the `statusLine` key
in `~/.claude/settings.json`, backing the file up first. Nothing else is touched.

## Reading it

| | |
|---|---|
| `×0.7→71%` | burn rate of the 5-hour window. `×1.0` is exactly on pace, `→71%` is where you land at the reset |
| `⟲1h 24m` | time until that window resets |
| `today 16/10%` | spent today / today's share of the weekly limit |
| `⚠>200K` | the conversation crossed the 200K-token pricing tier |

Green below 70% of the daily share, amber to 100%, red above. Columns line up
across lines on purpose — the countdown sits directly above the token counter.

When today's number isn't certain, it says so: `≥7/10%` is a lower bound,
`?/10%` means the state file can't be written.

<details>
<summary><b>How the daily budget works</b></summary>

**The quota** — the `10%` — is the weekly limit remaining at the start of the day
divided by the days left until the reset. It needs no history, and it stays fixed
for the whole day: a target that drifts as you spend is useless as a reference.

**Today's spend** — the `16%` — needs an anchor: how much of the weekly limit had
gone when the day began. Claude Code doesn't report that, so claude-pace keeps a
~120-byte state file and works it out.

The anchor is exact from your second day onward: if the status line never
rendered, Claude Code wasn't running, so nothing was spent. On install day the
hours before the first render were never observed, so the number is shown as a
lower bound (`≥`) until the next local midnight.

One assumption remains: usage from claude.ai, a phone, or another machine happens
without a render here, so it lands on the day it's first noticed. The weekly bar
is always truthful — only the per-day split can be off.
</details>

## Options

Available as flags on the command in `settings.json`, or as environment
variables. Flags win. Pass any of them straight to the installer:
`./install.sh --lang=ru --email=short`.

| Flag | Environment | Default | |
|---|---|---|---|
| `--lang=auto\|en\|ru` | `CLAUDE_PACE_LANG` | `auto` | language; `auto` reads `LANG`, falls back to English |
| `--email=off\|short\|full` | `CLAUDE_PACE_EMAIL` | `off` | show the signed-in account |
| `--compact` | `CLAUDE_PACE_COMPACT=1` | off | everything on one line |
| `--basic` | `CLAUDE_PACE_BASIC=1` | off | 16-color palette |
| `--state=PATH` | `CLAUDE_PACE_STATE` | `~/.claude/pace/state.json` | where the day anchor lives |
| | `NO_COLOR` | | no color at all; the bars stay readable |

The email is off by default because it lands in every screenshot and screen
share. English and Russian ship in the box, with identical column positions:

```
5h  ██░░░░░░░░    22% ×0.8→79% ⟲3h 36m  ·  7d ███░░░░░░░ 31% ⟲4d  today 4/16%
5ч  ██░░░░░░░░    22% ×0.8→79% ⟲3ч 36м  ·  7д ███░░░░░░░ 31% ⟲4д  сег 4/16%
```

Adding a language is one entry in the `STRINGS` table. Pull requests welcome.

## What it touches

stdin, `~/.claude.json` (read, only for `--email`), and
`~/.claude/pace/state.json` (read/write, written atomically so parallel sessions
can't corrupt it). No child processes, no network.

<details>
<summary><b>How it degrades</b></summary>

Claude Code renders a status line that throws as a blank line, with no error
anywhere. So every field is optional and every failure drops a segment instead of
the line: a missing payload field removes its segment, an unparseable `resets_at`
removes the countdown and the budget, a corrupt state file falls back to a lower
bound, malformed stdin renders nothing rather than an error. The tests cover
these paths.

The stdin contract was extracted from the Claude Code binary, version 2.1.227.
Fields are read defensively, so a newer version that adds fields is fine and one
that renames a field loses that segment rather than the whole line.
</details>

## Development

```bash
node test.mjs      # 33 black-box tests, no dependencies
node preview.mjs   # sample scenarios
```

## License

[MIT](LICENSE) — do what you like with it.
