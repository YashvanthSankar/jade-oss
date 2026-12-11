#!/usr/bin/env node
/* global process, console */
// Renames the product across the repo, in minutes, and can be re-run (idempotent: a second run changes nothing).
// Used for Steward → Jade (Ruling 51, Task 22); made generic in case the name changes again.
//
//   node scripts/rebrand.mjs --from steward --to jade --from-key-prefix stw          # the Steward → Jade run
//   node scripts/rebrand.mjs --from jade --to <name> [--key-prefix <p>] [--dry]       # a later rename
//
//   --from, --to         the brand word, lower case. Every case variant follows: Steward/steward/STEWARD → Jade/jade/JADE,
//                        so the UI text, the package scope (@jade/*), the env prefix (JADE_*), the signature headers
//                        (Jade-Signature …), the MCP server name, the compose project, /opt/<name>, the database and
//                        role, volumes, images, backups and the cron file all move together.
//   --from-key-prefix    the short prefix of agent keys and the session cookie before (default: --from), e.g. stw for
//                        stw_live_… and stw_session.
//   --key-prefix         the short prefix after (default: --to): <p>_live_… keys and the <p>_session cookie.
//   --dry                only report what would change.
//
// What it does, only in git-tracked files under INCLUDE and not under EXCLUDE:
//   - file and folder names (git mv), e.g. AskSteward.tsx → AskJade.tsx, ask-steward.md → ask-jade.md;
//   - text, case-preserving and word-boundary aware: "useSteward" becomes "useJade", but a word with letters glued on
//     ("stewardship", "getsteward") is left for a person to look at;
//   - compatibility lists: a line marked `rebrand:legacy=<kind>` holds an array of old names that keep working; the
//     old name of that kind is added to it (key: "<from-key-prefix>_live_", cookie: "<from-key-prefix>_session",
//     env: "<FROM>_", header: "<from>-"). So old agent keys, env names and webhook receivers keep working.
// What it leaves alone, on purpose:
//   - any line containing "rebrand:keep" (compatibility code and the guard that spots an old server install); with
//     "rebrand:keep-key", only the part before the first ":" (a YAML key with an old name; the value still moves);
//   - PROTECT patterns below: GitHub URLs, the local work folder and dev database, historical
//     design files, and prose that names an old brand on purpose ("formerly Steward", "the old `X`");
//   - infra/migrate-*.sh: they move a server from the old names to the new ones, so they must name both.
// After a run: `npm install` (relinks the renamed packages), `npm run openapi -w @<to>/api`, add redirects for renamed
// docs pages (next.config.ts), write a server migration like infra/migrate-to-jade.sh for the infra names, and read
// the leftovers this prints.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const v = process.argv[i + 1];
  if (!v || v.startsWith("--")) throw new Error(`--${name} needs a value`);
  return v;
}
const DRY = process.argv.includes("--dry");
const from = arg("from");
const to = arg("to");
if (!from || !to) {
  console.error("usage: node scripts/rebrand.mjs --from <old name> --to <new name> [--from-key-prefix p] [--key-prefix p] [--dry]");
  process.exit(2);
}
for (const [k, v] of Object.entries({ from, to })) if (!/^[a-z][a-z0-9]*$/.test(v)) throw new Error(`--${k} must be one lower-case word`);
const fromKey = arg("from-key-prefix", from);
const toKey = arg("key-prefix", to);
for (const [k, v] of Object.entries({ fromKey, toKey })) if (!/^[a-z][a-z0-9]*$/.test(v)) throw new Error(`${k} must be lower-case letters and digits`);

const title = (w) => w[0].toUpperCase() + w.slice(1);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const F = { lower: from, Title: title(from), UPPER: from.toUpperCase() };
const T = { lower: to, Title: title(to), UPPER: to.toUpperCase() };

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
process.chdir(root);

/** Paths (prefixes) that are rewritten. Root files are listed one by one. */
const INCLUDE = [
  "apps/",
  "packages/",
  "scripts/",
  "infra/",
  ".env.example",
  "AGENTS.md",
  "CLAUDE.md",
  "README.md",
  "package.json",
  "eslint.config.js",
  "vitest.config.ts",
  "tsconfig.json",
  "tsconfig.base.json",
];
/** Never touched: generated (the lockfile comes from npm install), historical, the server migrations, this script. */
const EXCLUDE = ["package-lock.json", "docs/design/", "scripts/rebrand.mjs", /^infra\/migrate-[\w.-]+\.sh$/, "node_modules/", ".superpowers/"];
const TEXT_EXT = /\.(ts|tsx|mts|cts|js|mjs|cjs|json|md|txt|css|html|svg|ya?ml|sh|example)$|(^|\/)(Dockerfile|[\w.-]+\.Dockerfile|Caddyfile)$/;

/** Kept as written. Matches are masked before replacing and put back after. */
const PROTECT = [
  /\.superpowers\/sdd\/[\w.-]+/g, // the local (git-ignored) work folder
  /github\.com\/[\w-]+\/[\w-]+/g, // repository URLs (GitHub redirects after a repo rename)
  /\bdocs\/design\/[\w.-]+/g, // historical design prototypes
  /\bsteward-v2\.html\b/g,
  /DB_NAME:-\w+/g, // the local dev database name (renaming it would orphan existing dev data)
  new RegExp(`\\b(?:formerly|was|renamed from|called) ${F.Title}\\b`, "g"), // prose about a rename
  new RegExp(`\\b${F.Title}\\s*(?:→|->)\\s*${T.Title}\\b`, "g"),
  /\b(?:old|older|legacy) `[^`\n]*`(?:(?:, | and | or |, and )`[^`\n]*`)*/g, // "the old `X`, `Y` and `Z`": legacy names
];

const RULES = [
  [new RegExp(`(?<![A-Za-z0-9])${esc(fromKey)}_live_`, "g"), `${toKey}_live_`],
  [new RegExp(`(?<![A-Za-z0-9])${esc(fromKey)}_session`, "g"), `${toKey}_session`],
  [new RegExp(`${F.Title}(?![a-z])`, "g"), T.Title],
  [new RegExp(`(?<![a-z])${F.lower}(?![a-z])`, "g"), T.lower],
  [new RegExp(`(?<![A-Z])${F.UPPER}(?![A-Z])`, "g"), T.UPPER],
];

/** The old name each compatibility list keeps accepting. */
const LEGACY = { key: `${fromKey}_live_`, cookie: `${fromKey}_session`, env: `${F.UPPER}_`, header: `${F.lower}-` };

const included = (f) =>
  INCLUDE.some((p) => f === p || (p.endsWith("/") && f.startsWith(p))) &&
  !EXCLUDE.some((p) => (p instanceof RegExp ? p.test(f) : f === p || (p.endsWith("/") && (f.startsWith(p) || f.includes(`/${p}`)))));

function addLegacy(line) {
  const kind = /rebrand:legacy=(\w+)/.exec(line)?.[1];
  const value = kind && LEGACY[kind];
  if (!value) return line;
  return line.replace(/\[([^\]]*)\]/, (all, inner) => {
    const items = [...inner.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
    if (items.includes(value)) return all;
    return `[${[...items, value].map((v) => JSON.stringify(v)).join(", ")}]`;
  });
}

function rewriteLine(line) {
  if (line.includes("rebrand:legacy=")) return addLegacy(line);
  // `OLD_NAME: ${NEW_NAME}  # rebrand:keep-key`: an old name on the left that stays, the current one on the right.
  if (line.includes("rebrand:keep-key")) {
    const i = line.indexOf(":");
    return line.slice(0, i + 1) + rewriteText(line.slice(i + 1));
  }
  if (line.includes("rebrand:keep")) return line;
  return rewriteText(line);
}

function rewriteText(line) {
  const saved = [];
  let s = line;
  for (const re of PROTECT) s = s.replace(re, (m) => `${saved.push(m) - 1}`);
  for (const [re, rep] of RULES) s = s.replace(re, rep);
  return s.replace(/(\d+)/g, (_, i) => saved[Number(i)]);
}

// 1. Paths. Deepest first so a renamed folder doesn't strand its children.
const files = () => execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
let moved = 0;
for (const f of files().filter(included).sort((a, b) => b.length - a.length)) {
  const dest = f.split("/").map(rewriteLine).join("/");
  if (dest === f) continue;
  if (existsSync(dest)) {
    console.warn(`skip rename (target exists): ${f} → ${dest}`);
    continue;
  }
  console.log(`${DRY ? "would move" : "move"}  ${f} → ${dest}`);
  moved++;
  if (!DRY) {
    execFileSync("mkdir", ["-p", path.dirname(dest)]);
    execFileSync("git", ["mv", f, dest]);
  }
}

// 2. Contents.
let changed = 0;
const left = [];
const leftover = new RegExp(`${esc(from)}|${esc(fromKey)}_`, "i");
for (const f of files()) {
  if (!included(f) || !TEXT_EXT.test(f) || !existsSync(f)) continue;
  const before = readFileSync(f, "utf8");
  const after = before.split("\n").map(rewriteLine).join("\n");
  if (after !== before) {
    changed++;
    console.log(`${DRY ? "would edit" : "edit"}  ${f}`);
    if (!DRY) writeFileSync(f, after);
  }
  after.split("\n").forEach((l, i) => {
    if (leftover.test(l)) left.push(`${f}:${i + 1}: ${l.trim().slice(0, 160)}`);
  });
}

console.log(`\n${moved} path(s) ${DRY ? "to move" : "moved"}, ${changed} file(s) ${DRY ? "to edit" : "edited"}.`);
console.log(`${left.length} line(s) still say ${from} or ${fromKey}_ (kept on purpose; check each):`);
for (const l of left) console.log(`  ${l}`);
