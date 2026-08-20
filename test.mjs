#!/usr/bin/env node
// Black-box tests: feed payloads to pace.mjs, assert on the rendered lines.
// No dependencies, no network, no runner flags — just `node test.mjs`.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PACE = join(HERE, "pace.mjs");
const TMP = mkdtempSync(join(tmpdir(), "claude-pace-test-"));

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed++;
  } catch (e) {
    failures.push(`${name}: ${e.message}`);
  }
}
function eq(actual, expected, what) {
  if (actual !== expected) throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function has(haystack, needle) {
  if (!haystack.includes(needle)) throw new Error(`expected to contain ${JSON.stringify(needle)}, got ${JSON.stringify(haystack)}`);
}
function lacks(haystack, needle) {
  if (haystack.includes(needle)) throw new Error(`expected NOT to contain ${JSON.stringify(needle)}, got ${JSON.stringify(haystack)}`);
}

const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

// Every run gets an isolated state file unless one is named explicitly.
let stateSeq = 0;
function run(payload, { args = [], state, env = {} } = {}) {
  const statePath = state ?? join(TMP, `state-${stateSeq++}.json`);
  const r = spawnSync(process.execPath, [PACE, `--state=${statePath}`, ...args], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", LANG: "en_US.UTF-8", ...env },
  });
  return { code: r.status, lines: strip(r.stdout).replace(/\n$/, "").split("\n"), statePath };
}

// A payload with the fields a real render carries. hoursToWeekReset is turned
// into an absolute instant so repeated renders share one weekly window.
function payload({ used5 = 41, used7 = 74, weekResetAt, hoursTo5h = 2.3, ctxPct = 14.5, tokens = 145000 } = {}) {
  const now = Date.now();
  const p = {
    model: { display_name: "Opus 5" },
    workspace: { current_dir: "/Users/dev/myproject" },
    context_window: {
      used_percentage: ctxPct,
      total_input_tokens: tokens,
      total_output_tokens: 0,
      context_window_size: 1000000,
    },
    exceeds_200k_tokens: tokens > 200000,
    rate_limits: {
      five_hour: { used_percentage: used5, resets_at: Math.round(now / 1000 + hoursTo5h * 3600) },
      seven_day: { used_percentage: used7 },
    },
  };
  if (weekResetAt !== null) {
    p.rate_limits.seven_day.resets_at = weekResetAt ?? Math.round(now / 1000 + 50 * 3600);
  }
  return p;
}

// ── never crash ──────────────────────────────────────────────────────────
for (const [name, input] of [
  ["empty stdin", ""],
  ["not json", "hello {{{"],
  ["empty object", "{}"],
  ["null", "null"],
  ["limits without resets_at", '{"rate_limits":{"seven_day":{"used_percentage":50}}}'],
  ["garbage resets_at", '{"rate_limits":{"seven_day":{"used_percentage":50,"resets_at":"nope"}}}'],
  ["reset in the past", '{"rate_limits":{"five_hour":{"used_percentage":50,"resets_at":1}}}'],
  ["warning without context", '{"exceeds_200k_tokens":true}'],
  ["wrong types", '{"rate_limits":{"five_hour":{"used_percentage":"lots"}},"context_window":[]}'],
]) {
  check(`survives ${name}`, () => eq(run(input).code, 0, "exit code"));
}

// ── daily budget ─────────────────────────────────────────────────────────
const week = Math.round(Date.now() / 1000 + 50 * 3600); // fixed weekly window

check("cold start reports a lower bound", () => {
  const r = run(payload({ used7: 74, weekResetAt: week }));
  has(r.lines[1], "today ≥0/");
});

check("spend accumulates within one day", () => {
  const state = join(TMP, "accumulate.json");
  run(payload({ used7: 74, weekResetAt: week }), { state });
  const r = run(payload({ used7: 79, weekResetAt: week }), { state });
  has(r.lines[1], "today ≥5/");
});

check("quota stays fixed as spend grows", () => {
  const state = join(TMP, "fixed-quota.json");
  run(payload({ used7: 74, weekResetAt: week }), { state });
  const a = run(payload({ used7: 79, weekResetAt: week }), { state }).lines[1];
  const b = run(payload({ used7: 90, weekResetAt: week }), { state }).lines[1];
  const q = (l) => l.match(/today ≥?\d+\/(\d+)%/)[1];
  eq(q(a), q(b), "quota");
});

check("day rollover drops the lower-bound mark", () => {
  const state = join(TMP, "rollover.json");
  const y = new Date(Date.now() - 86400000);
  writeFileSync(state, JSON.stringify({
    w: week * 1000, d: `${y.getFullYear()}-${y.getMonth() + 1}-${y.getDate()}`,
    u0: 40, e: true, lt: Date.now() - 9 * 3600 * 1000, lu: 60,
  }));
  const r = run(payload({ used7: 72, weekResetAt: week }), { state });
  has(r.lines[1], "today 12/");
  lacks(r.lines[1], "≥");
});

check("a window that began today needs no history", () => {
  // Reset 6d 20h out means the window started 4 hours ago, i.e. today.
  const fresh = Math.round(Date.now() / 1000 + 164 * 3600);
  const r = run(payload({ used7: 12, weekResetAt: fresh }));
  has(r.lines[1], "today 12/");
  lacks(r.lines[1], "≥");
});

check("unwritable state renders a question mark", () => {
  // A regular file used as a parent directory fails with ENOTDIR for everyone,
  // including root — unlike an unwritable path, which CI running as root would
  // happily create.
  const blocker = join(TMP, "not-a-directory");
  writeFileSync(blocker, "");
  const r = run(payload({ weekResetAt: week }), { state: join(blocker, "state.json") });
  has(r.lines[1], "today ?/");
});

check("corrupt state falls back instead of crashing", () => {
  const state = join(TMP, "corrupt.json");
  writeFileSync(state, "not json at all {{{");
  const r = run(payload({ weekResetAt: week }), { state });
  eq(r.code, 0, "exit code");
  has(r.lines[1], "today ");
});

check("no weekly resets_at means no budget and no countdown", () => {
  const r = run(payload({ weekResetAt: null }));
  lacks(r.lines[1], "today");
  lacks(r.lines[1].split("·")[1] ?? "", "⟲");
});

// ── alignment ────────────────────────────────────────────────────────────
check("countdown and token counter share a column", () => {
  const r = run(payload({ tokens: 250000, weekResetAt: week }));
  eq(r.lines[1].indexOf("⟲"), r.lines[2].indexOf("250K"), "column");
});

check("columns hold when only the >200K warning is present", () => {
  // used5 = 0 keeps burn rate absent while the warning is shown.
  const r = run(payload({ used5: 0, tokens: 250000, weekResetAt: week }));
  eq(r.lines[1].indexOf("⟲"), r.lines[2].indexOf("250K"), "column");
});

check("columns hold at three-digit percentages", () => {
  const r = run(payload({ used5: 100, ctxPct: 100, tokens: 250000, weekResetAt: week }));
  eq(r.lines[1].indexOf("⟲"), r.lines[2].indexOf("250K"), "column");
});

// ── bars ─────────────────────────────────────────────────────────────────
const filled = (line) => (line.match(/█/g) || []).length;
check("a nonzero spend always shows at least one cell", () => {
  eq(filled(run(payload({ used5: 0.5, weekResetAt: week })).lines[1].split("·")[0]), 1, "cells");
});
check("the bar only fills completely at 100%", () => {
  eq(filled(run(payload({ used5: 96, weekResetAt: week })).lines[1].split("·")[0]), 9, "cells");
  eq(filled(run(payload({ used5: 100, weekResetAt: week })).lines[1].split("·")[0]), 10, "cells");
});
check("zero spend shows an empty bar", () => {
  eq(filled(run(payload({ used5: 0, weekResetAt: week })).lines[1].split("·")[0]), 0, "cells");
});

// ── localization ─────────────────────────────────────────────────────────
check("english labels by default", () => {
  const r = run(payload({ weekResetAt: week }));
  has(r.lines[1], "5h ");
  has(r.lines[1], "7d ");
  has(r.lines[1], "today");
  has(r.lines[1], "2d 2h");
});
check("russian labels with --lang=ru", () => {
  const r = run(payload({ weekResetAt: week }), { args: ["--lang=ru"] });
  has(r.lines[1], "5ч ");
  has(r.lines[1], "7д ");
  has(r.lines[1], "сег");
  has(r.lines[1], "2д 2ч");
});
check("a russian shell locale alone changes nothing", () => {
  const r = run(payload({ weekResetAt: week }), { env: { LANG: "ru_RU.UTF-8" } });
  has(r.lines[1], "5h ");
});
check("--lang=auto opts in to locale detection", () => {
  const r = run(payload({ weekResetAt: week }), { args: ["--lang=auto"], env: { LANG: "ru_RU.UTF-8" } });
  has(r.lines[1], "5ч ");
});
check("--lang=auto still falls back to english", () => {
  const r = run(payload({ weekResetAt: week }), { args: ["--lang=auto"], env: { LANG: "de_DE.UTF-8" } });
  has(r.lines[1], "5h ");
});
check("an unknown language falls back to english", () => {
  const r = run(payload({ weekResetAt: week }), { args: ["--lang=klingon"] });
  has(r.lines[1], "5h ");
});
check("english and russian lines keep the same column layout", () => {
  const en = run(payload({ tokens: 250000, weekResetAt: week }));
  const ru = run(payload({ tokens: 250000, weekResetAt: week }), { args: ["--lang=ru"] });
  eq(en.lines[1].indexOf("⟲"), ru.lines[1].indexOf("⟲"), "countdown column");
});

// ── options ──────────────────────────────────────────────────────────────
check("email is hidden by default", () => {
  const r = run(payload({ weekResetAt: week }));
  lacks(r.lines[0], "@");
});
check("--compact renders a single line", () => {
  const r = run(payload({ weekResetAt: week }), { args: ["--compact"] });
  eq(r.lines.length, 1, "line count");
});
check("NO_COLOR emits no escape sequences", () => {
  const r = spawnSync(process.execPath, [PACE, `--state=${join(TMP, "nocolor.json")}`], {
    input: JSON.stringify(payload({ weekResetAt: week })), encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
  if (/\x1b\[/.test(r.stdout)) throw new Error("found an escape sequence");
});
check("--basic still colors, using 16-color codes", () => {
  const r = spawnSync(process.execPath, [PACE, "--basic", `--state=${join(TMP, "basic.json")}`], {
    input: JSON.stringify(payload({ weekResetAt: week })), encoding: "utf8",
    env: { ...process.env, NO_COLOR: "" },
  });
  if (/38;2;/.test(r.stdout)) throw new Error("truecolor leaked into basic mode");
  if (!/\x1b\[3[0-9]m/.test(r.stdout)) throw new Error("no 16-color codes found");
});
check("--help exits cleanly", () => {
  const r = spawnSync(process.execPath, [PACE, "--help"], { encoding: "utf8" });
  eq(r.status, 0, "exit code");
  has(r.stdout, "--lang");
});

rmSync(TMP, { recursive: true, force: true });

if (failures.length) {
  console.error(`${failures.length} failed, ${passed} passed\n`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`${passed} passed`);
