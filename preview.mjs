#!/usr/bin/env node
// Renders claude-pace against synthetic payloads so you can see what it looks
// like before installing it. Uses a throwaway state file and never touches the
// real one.
//
//   node preview.mjs            # english
//   node preview.mjs --lang=ru  # russian

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PACE = join(HERE, "pace.mjs");
const TMP = mkdtempSync(join(tmpdir(), "claude-pace-preview-"));
const passthrough = process.argv.slice(2);

const now = Date.now();
const hours = (h) => Math.round(now / 1000 + h * 3600);

function payload({ used5, hoursTo5h, used7, hoursTo7d, ctxPct, tokens, style }) {
  return {
    model: { display_name: "Opus 5" },
    thinking: { enabled: true },
    effort: { level: "high" },
    output_style: style ? { name: style } : { name: "default" },
    workspace: { current_dir: "/Users/dev/myproject" },
    context_window: {
      used_percentage: ctxPct,
      total_input_tokens: tokens,
      total_output_tokens: 0,
      context_window_size: 1000000,
    },
    exceeds_200k_tokens: tokens > 200000,
    rate_limits: {
      five_hour: { used_percentage: used5, resets_at: hours(hoursTo5h) },
      seven_day: { used_percentage: used7, resets_at: hours(hoursTo7d) },
    },
  };
}

// Each scenario gets a state file seeded so the day anchor is already known —
// otherwise every preview line would carry the "≥" lower-bound mark.
function render(title, p, { anchor }) {
  const state = join(TMP, `${title.replace(/\W+/g, "-")}.json`);
  const y = new Date(now - 86400000);
  writeFileSync(state, JSON.stringify({
    w: p.rate_limits.seven_day.resets_at * 1000,
    d: `${y.getFullYear()}-${y.getMonth() + 1}-${y.getDate()}`,
    u0: anchor, e: true, lt: now - 9 * 3600 * 1000, lu: anchor,
  }));
  const r = spawnSync(process.execPath, [PACE, `--state=${state}`, ...passthrough], {
    input: JSON.stringify(p), encoding: "utf8",
  });
  console.log(`\x1b[1m${title}\x1b[0m`);
  process.stdout.write(r.stdout);
  console.log();
}

console.log();
render(
  "On pace — plenty of room",
  payload({ used5: 22, hoursTo5h: 3.6, used7: 31, hoursTo7d: 96, ctxPct: 14.5, tokens: 145000 }),
  { anchor: 27 },
);
render(
  "Burning the 5-hour window fast — projected to hit the ceiling",
  payload({ used5: 68, hoursTo5h: 3.1, used7: 44, hoursTo7d: 72, ctxPct: 31.0, tokens: 310000 }),
  { anchor: 40 },
);
render(
  "Over today's share of the weekly limit",
  payload({ used5: 51, hoursTo5h: 1.4, used7: 88, hoursTo7d: 50, ctxPct: 62.0, tokens: 620000 }),
  { anchor: 72 },
);
render(
  "Weekly limit nearly gone with days still to go",
  payload({ used5: 12, hoursTo5h: 4.2, used7: 96, hoursTo7d: 64, ctxPct: 8.0, tokens: 80000, style: "Explanatory" }),
  { anchor: 94 },
);

rmSync(TMP, { recursive: true, force: true });
