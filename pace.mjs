#!/usr/bin/env node
// claude-pace — a status line for Claude Code that answers one question:
// am I on pace to make my rate limits last?
//
// The stdin contract was extracted from the compiled Claude Code binary
// (2.1.227). Every field is treated as optional: a missing field drops its
// segment instead of breaking the line.
//
// Design rules:
//   - never crash. A status line that throws renders as a blank line with no
//     error at all, so every failure path must degrade to "segment omitted";
//   - three lines: identity / limits / context. Claude Code renders each line
//     with wrap="truncate", so segment order is truncation priority;
//   - no child processes. Only stdin plus two small local files: ~/.claude.json
//     for the account email, and a state file for per-day spend.

import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";

const VERSION = "1.0.0";

// ── configuration ────────────────────────────────────────────────────────
// Flags beat environment variables, which beat defaults. Flags exist because
// settings.json holds the status line as a single command string: appending
// "--lang=ru" there is more predictable than exporting a variable and hoping
// it survives into whatever shell Claude Code spawns.
const argv = process.argv.slice(2);
function flag(name) {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (hit === undefined) return undefined;
  const eq = hit.indexOf("=");
  return eq === -1 ? "" : hit.slice(eq + 1);
}
function opt(name, envName, fallback) {
  const f = flag(name);
  if (f !== undefined && f !== "") return f;
  const e = process.env[envName];
  return e !== undefined && e !== "" ? e : fallback;
}
function boolOpt(name, envName) {
  return flag(name) !== undefined || process.env[envName] === "1";
}

if (flag("help") !== undefined || flag("h") !== undefined) {
  process.stdout.write(`claude-pace ${VERSION} — status line for Claude Code

Usage: pace.mjs [options]   (reads the status line JSON payload on stdin)

  --lang=en|ru|auto   interface language, default en (env CLAUDE_PACE_LANG)
                      "auto" follows the shell locale
  --email=off|short|full
                      show the active account      (env CLAUDE_PACE_EMAIL)
  --compact           render everything on one line (env CLAUDE_PACE_COMPACT=1)
  --basic             16-color fallback palette     (env CLAUDE_PACE_BASIC=1)
  --state=PATH        per-day spend state file      (env CLAUDE_PACE_STATE)
  --version, --help

NO_COLOR disables color entirely.
`);
  process.exit(0);
}
if (flag("version") !== undefined) {
  process.stdout.write(`${VERSION}\n`);
  process.exit(0);
}

const NO_COLOR = !!process.env.NO_COLOR;
const BASIC = boolOpt("basic", "CLAUDE_PACE_BASIC");
const COMPACT = boolOpt("compact", "CLAUDE_PACE_COMPACT");
// Off by default: the account email lands in every screenshot and every screen
// share, and a status line is a bad place to leak one by surprise.
const EMAIL_MODE = opt("email", "CLAUDE_PACE_EMAIL", "off");

// ── localization ─────────────────────────────────────────────────────────
// Only labels and time units are language-dependent. Numbers and the symbols
// (×, →, ⟲, ⚠, ≥) read the same everywhere and stay as they are.
const STRINGS = {
  en: { five: "5h", seven: "7d", ctx: "ctx", today: "today", d: "d", h: "h", m: "m" },
  ru: { five: "5ч", seven: "7д", ctx: "ctx", today: "сег", d: "д", h: "ч", m: "м" },
};
function detectLang() {
  const raw = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "";
  return raw.toLowerCase().startsWith("ru") ? "ru" : "en";
}
// English by default rather than locale-detected. A shell locale says what
// language your dates and sort order are in, not what language you want a
// developer tool in, and a status line that silently changes wording because
// of an environment variable is a surprise. Locale detection stays available,
// but you have to ask for it with --lang=auto.
const LANG = (() => {
  const v = opt("lang", "CLAUDE_PACE_LANG", "en");
  if (v === "auto") return detectLang();
  return STRINGS[v] ? v : "en";
})();
const T = STRINGS[LANG];

const SEP = "  ·  ";
const BAR_WIDTH = 10;
// Scale labels are padded to a common width. Without it "5h" and "ctx" differ
// in length and shift their bars relative to each other on adjacent lines.
const LABEL_W = 3;
const label = (t) => t.padEnd(LABEL_W);
// Percentages are right-aligned to the width of the longest value ("100.0%").
// Without it the indicator that follows — burn rate on the limits line, the
// >200K warning on the context line — drifts out of its column.
const PCT_W = 6;
const pct = (t) => t.padStart(PCT_W);

// ── palette: muted and natural ───────────────────────────────────────────
// An analogous run green→teal→dusty blue→lavender, all of similar lightness,
// so they do not compete. Warm tones (ochre, terracotta) are reserved for
// alarm: as the only warm spots on a cool field they read on their own,
// without needing saturation.
// Truecolor by default; --basic falls back to 16 colors for terminals without
// 24-bit support.
const rgb = (r, g, b) => `38;2;${r};${g};${b}`;
const P = BASIC
  ? { REPLY: "37", ACCOUNT: "35", PROJECT: "36",
      MOSS: "32", AMBER: "33", CLAY: "31", MUTED: "2", TRACK: "2" }
  : {
      // Top line: exactly three colors, one per meaning group.
      REPLY:   rgb(232, 237, 228), // #E8EDE4 warm white — model, effort, style
      ACCOUNT: rgb(176, 162, 196), // #B0A2C4 dusty lavender — account
      PROJECT: rgb(111, 168, 160), // #6FA8A0 muted teal — project

      // Scales. Warm tones mean trouble and never appear on the top line.
      MOSS:  rgb(127, 176, 105), // #7FB069 moss — normal
      AMBER: rgb(214, 178, 122), // #D6B27A sand ochre — caution
      CLAY:  rgb(216, 122, 110), // #D87A6E terracotta — critical
      MUTED: rgb(122, 133, 122), // #7A857A grey-green — labels
      TRACK: rgb(64, 72, 64),    // #404840 empty part of a bar
    };

function color(code, s) {
  if (NO_COLOR || !code) return s;
  return `\x1b[${code}m${s}\x1b[0m`;
}

function safe(fn, fallback) {
  try { return fn(); } catch { return fallback; }
}

// Thresholds: calm below 60%, caution below 85%, critical above.
function thresholdColor(p) {
  if (typeof p !== "number" || Number.isNaN(p)) return null;
  if (p > 85) return P.CLAY;
  if (p >= 60) return P.AMBER;
  return P.MOSS;
}

// Bar. The glyphs stay distinguishable without color, so NO_COLOR is readable.
function bar(p0) {
  const p = Math.max(0, Math.min(100, typeof p0 === "number" ? p0 : 0));
  // The bar must not lie at the edges: any nonzero spend gets at least one cell
  // (an empty bar at 4.5% reads as "not started"), and it only fills completely
  // at 100% (at 96% plain rounding would show 10 of 10).
  const raw = Math.round((p / 100) * BAR_WIDTH);
  const filled = p <= 0 ? 0 : p >= 100 ? BAR_WIDTH : Math.min(BAR_WIDTH - 1, Math.max(1, raw));
  return color(thresholdColor(p), "█".repeat(filled)) + color(P.TRACK, "░".repeat(BAR_WIDTH - filled));
}

function compactTokens(n) {
  if (typeof n !== "number" || Number.isNaN(n)) return null;
  if (n >= 1000) {
    const k = n / 1000;
    return `${k.toFixed(k < 10 ? 1 : 0)}K`;
  }
  return `${n}`;
}

// resets_at has no guaranteed format across versions — accept all three.
function parseResetsAt(v) {
  if (v === undefined || v === null) return null;
  let ms = null;
  if (typeof v === "number") {
    ms = v > 1e12 ? v : v * 1000;            // 13 digits = ms, 10 = seconds
  } else if (typeof v === "string") {
    if (/^\d+$/.test(v)) {
      ms = v.length >= 13 ? Number(v) : Number(v) * 1000;
    } else {
      const parsed = Date.parse(v);
      if (!Number.isNaN(parsed)) ms = parsed;
    }
  }
  return ms === null || Number.isNaN(ms) ? null : ms;
}

// null once the reset moment has passed: "0m" would be misleading.
function formatRelative(ms) {
  const diffMs = ms - Date.now();
  if (diffMs <= 0) return null;
  const totalMin = Math.round(diffMs / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h >= 24) {
    const d = Math.floor(h / 24), rh = h % 24;
    return rh ? `${d}${T.d} ${rh}${T.h}` : `${d}${T.d}`;
  }
  if (h > 0) return m ? `${h}${T.h} ${m}${T.m}` : `${h}${T.h}`;
  return `${m}${T.m}`;
}

// ── burn rate of the 5-hour window ───────────────────────────────────────
// A bare percentage is ambiguous: 41% after 20 minutes and 41% after 4 hours
// mean opposite things. Reconstruct the elapsed fraction of the window from
// resets_at and compare it against the consumed fraction of the limit.
// rate = 1.0 is exactly on pace; projected extrapolates spend to the reset.
const FIVE_HOUR_MS = 5 * 3600 * 1000;
function burnRate(used, resetsAt) {
  const resetMs = parseResetsAt(resetsAt);
  if (resetMs === null) return null;
  const remaining = resetMs - Date.now();
  if (remaining <= 0 || remaining > FIVE_HOUR_MS) return null; // window unrecognizable
  const elapsedFrac = (FIVE_HOUR_MS - remaining) / FIVE_HOUR_MS;
  if (elapsedFrac < 0.05) return null; // first 15 minutes: estimate too noisy
  return { rate: used / 100 / elapsedFrac, projected: used / elapsedFrac };
}

// ── daily budget of the weekly limit ─────────────────────────────────────
// Answers "how much can I spend today and still make it to the reset".
//
// The quota (denominator) needs no history: the limit remaining at the start
// of the day divided by the number of days until the reset. It stays fixed for
// the whole day on purpose — a drifting target is useless as a reference.
//
// Today's spend (numerator) needs an anchor: used_percentage as of the start of
// the day. The payload does not carry it, so we accumulate it ourselves.
const WEEK_MS = 7 * 24 * 3600 * 1000;
const STATE_PATH = opt("state", "CLAUDE_PACE_STATE", join(homedir(), ".claude", "pace", "state.json"));

function midnightOf(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
function dayKeyOf(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function dailyBudget(used, resetsAt) {
  const w = parseResetsAt(resetsAt);
  if (w === null) return null;
  const now = Date.now();
  const untilReset = w - now;
  if (untilReset <= 0 || untilReset > WEEK_MS) return null; // window unrecognizable
  const windowStart = w - WEEK_MS;
  const midnight = midnightOf(now);
  const dayKey = dayKeyOf(now);
  // Start of "today" inside the window: if the week began after midnight, count
  // from the start of the week — anything before it belongs to the old window.
  const dayStart = Math.max(midnight, windowStart);

  let st = safe(() => JSON.parse(readFileSync(STATE_PATH, "utf8")), null);
  // Tolerate jitter in resets_at: more than a minute apart is a different window.
  if (!st || typeof st !== "object" || typeof st.w !== "number" || Math.abs(st.w - w) > 60000) st = null;

  let u0, exact;
  if (windowStart >= midnight) {
    u0 = 0;                     // window began today: by definition zero before it
    exact = true;
  } else if (st && st.d === dayKey && typeof st.u0 === "number") {
    u0 = st.u0;
    exact = st.e !== false;
  } else if (st && typeof st.lu === "number") {
    // The day rolled over but the window did not: the anchor is the last sample
    // of the previous day. We treat it as exact, because no render means no
    // running Claude Code means nothing was spent. Usage from claude.ai or from
    // another machine breaks that assumption: it lands on the day it is noticed.
    u0 = st.lu;
    exact = true;
  } else {
    // First run in the middle of a day: the start of the day was never observed,
    // so this is a lower bound only. The gap closes at the next local midnight.
    u0 = used;
    exact = false;
  }

  const daysLeft = (w - dayStart) / 86400000;
  if (daysLeft <= 0) return null;

  const written = safe(() => {
    mkdirSync(dirname(STATE_PATH), { recursive: true });
    const tmp = `${STATE_PATH}.${process.pid}.tmp`;
    // Every parallel session writes this file, with identical data. rename is
    // atomic, so the race is harmless and a half-written file cannot appear.
    writeFileSync(tmp, JSON.stringify({ w, d: dayKey, u0, e: exact, lt: now, lu: used }));
    renameSync(tmp, STATE_PATH);
    return true;
  }, false);

  return {
    spent: Math.max(0, used - u0),
    quota: Math.max(0, 100 - u0) / daysLeft,
    exact,
    written,
  };
}

// The active account email. The status line payload does not carry it, so the
// only source is ~/.claude.json (oauthAccount.emailAddress) — the same file the
// CLI reads. Read every render rather than cached: switching accounts should be
// visible at once, and parsing costs a fraction of a millisecond.
function accountEmail() {
  const raw = safe(() => readFileSync(join(homedir(), ".claude.json"), "utf8"), null);
  if (!raw) return null;
  const email = safe(() => JSON.parse(raw)?.oauthAccount?.emailAddress, null);
  if (!email || typeof email !== "string") return null;
  if (EMAIL_MODE === "short") return email.split("@")[0];
  return email;
}

function readStdinSync() {
  return safe(() => readFileSync(0, "utf8"), "");
}

function main() {
  const raw = readStdinSync();
  const data = raw ? safe(() => JSON.parse(raw), {}) : {};

  // ── line 1: who and where ──────────────────────────────────────────────
  const top = [];

  const modelName = data?.model?.display_name;
  if (modelName) {
    const tags = [];
    if (data?.fast_mode) tags.push("fast");
    if (data?.thinking?.enabled) tags.push("think");
    top.push(color(P.REPLY, modelName + (tags.length ? ` (${tags.join(",")})` : "")));
  }

  const effortLevel = data?.effort?.level;
  if (effortLevel) top.push(color(P.REPLY, `effort:${effortLevel}`));

  const styleName = data?.output_style?.name;
  if (styleName && styleName !== "default") top.push(color(P.REPLY, styleName));

  const vimMode = data?.vim?.mode;
  if (vimMode) top.push(color(P.REPLY, vimMode));

  if (EMAIL_MODE !== "off") {
    const email = accountEmail();
    if (email) top.push(color(P.ACCOUNT, email));
  }

  const dirParts = [];
  const currentDir = data?.workspace?.current_dir;
  if (currentDir) {
    const base = safe(() => currentDir.split("/").filter(Boolean).pop(), null);
    if (base) dirParts.push(base);
  }
  const branch = data?.worktree?.branch;
  if (branch) dirParts.push(`⎇ ${branch}`);
  if (dirParts.length) top.push(color(P.PROJECT, dirParts.join(" ")));

  const pr = data?.pr;
  if (pr && pr.number) {
    top.push(color(P.PROJECT, `PR#${pr.number}${pr.review_state ? ` ${pr.review_state}` : ""}`));
  }

  // ── shared indicator slot ──────────────────────────────────────────────
  // The burn rate (limits line) and the >200K warning (context line) occupy the
  // same column but differ in length: "×0.7→74%" is 8 cells, "⚠>200K" is 7.
  // Without a shared width everything after them — the reset countdown and the
  // token counter — drifts apart by a column. Compute the width from both at
  // once; if neither indicator is present, do not reserve the slot at all.
  const fiveRaw = data?.rate_limits?.five_hour;
  const burn =
    fiveRaw && typeof fiveRaw.used_percentage === "number"
      ? burnRate(fiveRaw.used_percentage, fiveRaw.resets_at)
      : null;
  const burnStr = burn
    ? `×${burn.rate < 10 ? burn.rate.toFixed(1) : Math.round(burn.rate)}→${Math.min(999, Math.round(burn.projected))}%`
    : "";
  const warnStr = data?.exceeds_200k_tokens ? "⚠>200K" : "";
  const IND_W = Math.max(burnStr.length, warnStr.length);
  const slot = (t) => t.padEnd(IND_W);

  // ── line 3: context window ─────────────────────────────────────────────
  let ctxLine = "";
  const cw = data?.context_window;
  if (cw && typeof cw === "object") {
    const usedPct = typeof cw.used_percentage === "number" ? cw.used_percentage : null;
    const inputTok = cw.total_input_tokens;
    const outputTok = cw.total_output_tokens;
    const windowSize = cw.context_window_size;
    if (usedPct !== null || (typeof inputTok === "number" && typeof windowSize === "number")) {
      const parts = [color(P.MUTED, label(T.ctx))];
      if (usedPct !== null) {
        parts.push(bar(usedPct), color(thresholdColor(usedPct), pct(`${usedPct.toFixed(1)}%`)));
      }
      if (IND_W) parts.push(color(warnStr ? P.CLAY : null, slot(warnStr)));
      const usedTokens =
        typeof inputTok === "number" && typeof outputTok === "number" ? inputTok + outputTok
        : typeof inputTok === "number" ? inputTok
        : null;
      const usedCompact = usedTokens !== null ? compactTokens(usedTokens) : null;
      const sizeCompact = typeof windowSize === "number" ? compactTokens(windowSize) : null;
      if (usedCompact && sizeCompact) parts.push(color(P.MUTED, `${usedCompact}/${sizeCompact}`));
      ctxLine = parts.join(" ");
    }
  }

  // ── line 2: rate limits ────────────────────────────────────────────────
  const limits = [];
  const rl = data?.rate_limits;
  if (rl && typeof rl === "object") {
    const five = rl.five_hour;
    if (five && typeof five.used_percentage === "number") {
      const p5 = five.used_percentage;
      const seg = [color(P.MUTED, label(T.five)), bar(p5), color(thresholdColor(p5), pct(`${p5.toFixed(0)}%`))];
      if (IND_W) {
        // Colored by consequence rather than by speed: what matters is whether
        // this pace runs into the ceiling, not how fast it looks.
        const projColor = !burn ? null : burn.projected > 100 ? P.CLAY : burn.projected >= 90 ? P.AMBER : P.MOSS;
        seg.push(color(projColor, slot(burnStr)));
      }
      const rel = (() => { const m = parseResetsAt(five.resets_at); return m === null ? null : formatRelative(m); })();
      if (rel) seg.push(color(P.MUTED, `⟲${rel}`));
      limits.push(seg.join(" "));
    }
    const seven = rl.seven_day;
    if (seven && typeof seven.used_percentage === "number") {
      const p7 = seven.used_percentage;
      const seg = [color(P.MUTED, T.seven), bar(p7), color(thresholdColor(p7), `${p7.toFixed(0)}%`)];
      const rel = (() => { const m = parseResetsAt(seven.resets_at); return m === null ? null : formatRelative(m); })();
      if (rel) seg.push(color(P.MUTED, `⟲${rel}`));
      const budget = dailyBudget(p7, seven.resets_at);
      if (budget) {
        const q = Math.round(budget.quota);
        const ratio = budget.quota > 0 ? budget.spent / budget.quota : budget.spent > 0 ? Infinity : 1;
        const c = ratio > 1 ? P.CLAY : ratio >= 0.7 ? P.AMBER : P.MOSS;
        // "≥" — the start of the day was never observed, this is a lower bound.
        // "?" — the state file cannot be written, so today's spend is unknown.
        const body = budget.written ? `${Math.round(budget.spent)}/${q}%` : `?/${q}%`;
        const mark = budget.written && !budget.exact ? color(P.MUTED, "≥") : "";
        seg.push(` ${color(P.MUTED, T.today)} ${mark}${color(c, body)}`);
      }
      limits.push(seg.join(" "));
    }
  }
  const limitLine = limits.join(SEP);

  const lines = COMPACT
    ? [[top.filter(Boolean).join(SEP), limitLine, ctxLine].filter(Boolean).join(SEP)]
    : [top.filter(Boolean).join(SEP), limitLine, ctxLine];

  const out = lines.filter((l) => l && l.length).join("\n");
  if (out) process.stdout.write(out + "\n");
}

safe(main, undefined);
