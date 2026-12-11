import { describe, expect, it } from "vitest";
import { checkpointBody, evidenceLabel, MEMORY_TEXT_MAX, Op, reviewAfterFor, secretKind, splitMemoryDraft } from "./index.ts";

describe("splitMemoryDraft (Import)", () => {
  it("splits a CLAUDE.md by headings and bullets, guessing kinds from the headings, deterministically", () => {
    const md = `# Orbit: notes for agents

Orbit is the mobile app. The API is in a separate repo.

## Rules
- Never push to main; open a pull request.
- **Always** run \`npm run lint\` before committing.
  Lint is fast, under 10 seconds.

## Where things are
1. App code: \`apps/mobile\`
2. Deploy: \`infra/deploy.sh\` from a clean tree.

Run the tests:
\`\`\`
npm test -- --maxWorkers=4
\`\`\`

## Gotchas
- The e2e suite needs port 3101 free.

## Decisions
- We chose Expo over bare React Native for OTA updates.

### Open questions
- Do we still need the old billing page?
`;
    const drafts = splitMemoryDraft(md);
    expect(drafts).toEqual([
      { kind: "fact", text: "Orbit is the mobile app. The API is in a separate repo.", heading: "Orbit: notes for agents" },
      { kind: "rule", text: "Never push to main; open a pull request.", heading: "Rules" },
      { kind: "rule", text: "Always run `npm run lint` before committing. Lint is fast, under 10 seconds.", heading: "Rules" },
      { kind: "where", text: "App code: `apps/mobile`", heading: "Where things are" },
      { kind: "where", text: "Deploy: `infra/deploy.sh` from a clean tree.", heading: "Where things are" },
      { kind: "where", text: "Run the tests: `npm test -- --maxWorkers=4`", heading: "Where things are" },
      { kind: "gotcha", text: "The e2e suite needs port 3101 free.", heading: "Gotchas" },
      { kind: "decision", text: "We chose Expo over bare React Native for OTA updates.", heading: "Decisions" },
      { kind: "open_question", text: "Do we still need the old billing page?", heading: "Open questions" },
    ]);
    expect(splitMemoryDraft(md)).toEqual(drafts);
  });

  it("guesses from the line when the heading says nothing, and cuts long paragraphs at sentence ends", () => {
    const drafts = splitMemoryDraft(`## Misc
- Never commit .env files.
- The cache breaks when two builds run at once.
- Logs are in \`/var/log/orbit\`.
- Why does the worker restart at 3am?
- Orbit has 3 environments.`);
    expect(drafts.map((d) => d.kind)).toEqual(["rule", "gotcha", "where", "open_question", "fact"]);
    const long = splitMemoryDraft(`${"This sentence is about the release process and its steps. ".repeat(20)}`);
    expect(long.length).toBeGreaterThan(1);
    for (const d of long) expect(d.text.length).toBeLessThanOrEqual(MEMORY_TEXT_MAX);
    expect(long.map((d) => d.text).join(" ")).toBe("This sentence is about the release process and its steps. ".repeat(20).trim());
  });

  it("skips tables, comments and empty input", () => {
    expect(splitMemoryDraft("")).toEqual([]);
    expect(splitMemoryDraft("| a | b |\n|---|---|\n| 1 | 2 |\n<!-- hidden -->\n---")).toEqual([]);
  });
});

describe("secretKind (the secret guard)", () => {
  it("catches common keys and tokens", () => {
    const hits: [string, string][] = [
      ["jade_live_abcdefghijklmnop_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcd", "Jade agent key"],
      ["sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789", "Anthropic key"],
      ["sk-proj-AbCdEfGhIjKlMnOpQrStUvWx", "OpenAI key"],
      ["ghp_abcdefghijklmnopqrstuvwxyz0123456789AB", "GitHub token"],
      ["github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyzABCDEFGH", "GitHub token"],
      ["AKIAABCDEFGHIJKLMNOP", "AWS key"],
      ["AIza" + "SyA-abcdefghijklmnopqrstuvwxyz01234", "Google API key"],
      ["xoxb-1234567890-abcdefghij", "Slack token"],
      ["" + ["sk", "live", "51Habcdefghijklmnop"].join("_") + "", "Stripe key"],
      ["whsec_abcdefghijklmnopqrstuv", "webhook secret"],
      ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U", "JSON web token"],
      ["-----BEGIN OPENSSH PRIVATE KEY-----", "private key"],
      ["Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345", "bearer token"],
      ["postgres://jade:hunter2secret@db.internal/jade", "password in a URL"],
      ["API_KEY=8f3a9c2e7b1d4f6a0c9e8b7d6a5f4e3c", "secret assignment"],
      ['"client_secret": "Zx81mQ0pLk3vB7nR2tY6uW9e"', "secret assignment"],
    ];
    for (const [text, kind] of hits) expect(secretKind(`note: ${text} end`), text).toBe(kind);
  });

  it("catches .env lines, 'api key: …' and bare 64+ hex (review cases)", () => {
    const hex64 = "0123456789abcdef".repeat(4);
    const hits: [string, string][] = [
      ["DB_PASSWORD=Hunter2Hunter2Hunter2xx", "secret in an env line"],
      ["JWT_SECRET=9f8e7d6c5b4a39281706f5e4d3c2b1a0", "secret in an env line"],
      ["GITHUB_TOKEN=abcdef0123456789abcdef0123456789abcd", "secret in an env line"],
      [`JADE_MASTER_KEY=${hex64}`, "secret in an env line"],
      ["export STRIPE_SECRET='rk9f8e7d6c5b4a39'", "secret in an env line"],
      ["api key: AbCdEf0123456789XyZ", "secret assignment"],
      // Joined, but the parts aren't words: a uuid or mixed hex is still a secret.
      ["API_TOKEN=3c9a7d10-5b2e-4f8a-9c41-6d7e8f901a23", "secret in an env line"],
      ["SESSION_SECRET=a1b2c3d4e5-f6g7h8i9j0", "secret in an env line"],
      [`the signing key is ${hex64}`, "hex key"],
    ];
    for (const [text, kind] of hits) expect(secretKind(text), text).toBe(kind);
  });

  it("allows paths, dotted names and references next to secret words (review cases)", () => {
    const fine = [
      "Auth: send Bearer process.env.JADE_API_KEY in the header",
      "Auth: apps/api/src/routes/v1/auth.ts",
      "Token: apps/api/src/v1/tokens.ts",
      "API_KEY=process.env.ORBIT_API_KEY2 in the worker",
      "JWT_SECRET=$JWT_SECRET from the vault",
      "DB_PASSWORD=<set in 1Password>",
      "SECRET_KEY=changeme (dev only)",
      `Pin the image to sha256:${"0123456789abcdef".repeat(4)}`,
      "Commit 3f9a2c1d4e5b6a7980f1e2d3c4b5a69788f7e6d5 broke the build.",
      // Readable names joined by "-", "_" or "." are not secrets (fix round 2).
      "CACHE_KEY=build-v2-node20-linux",
      "DEPLOY_KEY=release-2026-12-orbit",
      "api_key: orbit-staging-v2-eu-west1",
    ];
    for (const t of fine) expect(secretKind(t), t).toBeNull();
  });

  it("leaves ordinary engineering notes alone", () => {
    const fine = [
      "The Stripe key is in .env as STRIPE_SECRET (never commit it).",
      "Send Authorization: Bearer $JADE_KEY with every request.",
      "Use the header `Authorization: Bearer jade_live_…`.",
      "The password reset flow lives in auth/reset.ts.",
      "token refresh happens every 15 minutes in auth/refresh.ts",
      "Task ORB-12 is a risk-free change; see desk-setup.md.",
      "Commit 3f9a2c1d4e5b fixed the cache; PR https://git.example.com/orbit/app/pull/41",
      "secret: see 1Password item 'Orbit staging'",
      "postgres://localhost:5432/orbit for dev",
      "The UUID 3c9a7d10-5b2e-4f8a-9c41-6d7e8f901a23 is the Orbit project id.",
    ];
    for (const t of fine) expect(secretKind(t), t).toBeNull();
  });
});

describe("memory ops and helpers", () => {
  it("review dates by kind", () => {
    const from = new Date("2026-12-09T00:00:00Z");
    expect(reviewAfterFor("fact", from)?.toISOString()).toBe("2027-02-07T00:00:00.000Z");
    expect(reviewAfterFor("where", from)?.toISOString()).toBe("2027-02-07T00:00:00.000Z");
    expect(reviewAfterFor("gotcha", from)?.toISOString()).toBe("2027-03-09T00:00:00.000Z");
    for (const k of ["rule", "decision", "open_question"] as const) expect(reviewAfterFor(k, from)).toBeNull();
  });

  it("validates memory and note ops: one idea of at most 500 characters, known kinds, http(s) evidence", () => {
    const projectId = "3c9a7d10-5b2e-4f8a-9c41-6d7e8f901a23";
    expect(Op.safeParse({ op: "memory.create", projectId, kind: "gotcha", text: "  Port 3101 must be free.  " }).data).toMatchObject({ text: "Port 3101 must be free." });
    expect(Op.safeParse({ op: "memory.create", projectId, kind: "gotcha", text: "x".repeat(501) }).success).toBe(false);
    expect(Op.safeParse({ op: "memory.create", projectId, kind: "opinion", text: "x" }).success).toBe(false);
    expect(Op.safeParse({ op: "memory.create", projectId, kind: "fact", text: "x", evidence: { urls: ["javascript:alert(1)"] } }).success).toBe(false);
    expect(Op.safeParse({ op: "task.checkpoint", taskId: projectId, done: "a", next: "" }).success).toBe(false);
    expect(Op.safeParse({ op: "note.create", taskId: projectId, text: "x".repeat(4001) }).success).toBe(false);
  });

  it("labels evidence links and writes checkpoint bodies", () => {
    expect(evidenceLabel("https://git.example.com/orbit/app/pull/41")).toBe("PR #41");
    expect(evidenceLabel("https://gitlab.example.com/orbit/app/-/merge_requests/7")).toBe("PR #7");
    expect(evidenceLabel("https://git.example.com/orbit/app/commit/3f9a2c1d4e5b")).toBe("commit 3f9a2c1");
    expect(evidenceLabel("https://git.example.com/orbit/app/issues/9")).toBe("issue #9");
    expect(evidenceLabel("https://www.docs.example.com/guide")).toBe("docs.example.com");
    expect(checkpointBody({ done: "A", next: "B", files: ["x.ts", "y.ts"], blockers: "C", decisions: ["D", "E"] })).toBe(
      "Done: A\nNext: B\nFiles: x.ts, y.ts\nBlockers: C\nDecisions: D; E",
    );
  });
});
