import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAgentKey } from "../agents/keys.js";
import { PEPPER } from "../auth/auth.test-util.js";
import { type Api, makeApi } from "../routes/routes.test-util.js";
import { WEBHOOK_EVENTS } from "../webhooks/events.js";
import { signatureHeader } from "../webhooks/signing.js";
import { ROUTES, buildOpenApi, openApiPath, openApiText } from "./openapi.js";

/**
 * The public docs (Task 20) are checked against the running code: the OpenAPI document and the REST page list
 * every route the app serves, the MCP page documents every tool and argument the server offers, and the
 * webhook verification snippets really verify Jade's signatures.
 */

const WEB = fileURLToPath(new URL("../../../web/", import.meta.url));
const doc = (slug: string) => readFileSync(path.join(WEB, "content", "docs", `${slug}.md`), "utf8");

let api: Api;
beforeAll(async () => {
  api = await makeApi();
});
afterAll(async () => {
  await api.h.close().catch(() => {});
});

/** Every route the Hono app serves, as "METHOD /path". Middleware (method ALL) is left out; /mcp is POST. */
function appRoutes(): string[] {
  const out = new Set<string>();
  for (const r of api.app.routes) {
    if (r.method === "ALL") {
      if (r.path === "/mcp") out.add("POST /mcp");
      continue;
    }
    out.add(`${r.method} ${r.path}`);
  }
  return [...out].sort();
}
const documented = () => [...new Set(ROUTES.map((r) => `${r.method.toUpperCase()} ${r.path}`))].sort();

describe("openapi.json", () => {
  it("documents exactly the routes the app serves", () => {
    expect(appRoutes().length).toBeGreaterThanOrEqual(50);
    expect(documented()).toEqual(appRoutes());
  });

  it("is a valid-looking OpenAPI 3.1 document with request schemas from the real routes", () => {
    const d = buildOpenApi() as { openapi: string; paths: Record<string, Record<string, { requestBody?: { content: Record<string, { schema: { properties?: Record<string, unknown> } }> } }>> };
    expect(d.openapi).toBe("3.1.0");
    const create = d.paths["/v1/tasks"]!.post!.requestBody!.content["application/json"]!.schema;
    expect(Object.keys(create.properties ?? {})).toEqual(expect.arrayContaining(["title", "projectKey", "projectId", "due", "priority", "labels"]));
    const hooks = d.paths["/v1/webhooks"]!.post!.requestBody!.content["application/json"]!.schema as { properties: { events: { items: { enum: string[] } } } };
    expect(hooks.properties.events.items.enum).toEqual([...WEBHOOK_EVENTS]);
    // Agent keys: create and edit (Ruling 47), with keys for all projects (Task 17b).
    const props = (p: string, m: "post" | "patch") => Object.keys(d.paths[p]![m]!.requestBody!.content["application/json"]!.schema.properties ?? {});
    expect(props("/v1/agents", "post")).toEqual(expect.arrayContaining(["name", "projectIds", "allProjects", "scopes"]));
    expect(props("/v1/agents/{keyId}", "patch")).toEqual(expect.arrayContaining(["name", "projectIds", "allProjects", "scopes"]));
  });

  it("the committed file is up to date (run `npm run openapi -w @jade/api`)", () => {
    expect(readFileSync(path.join(WEB, "content", "openapi.json"), "utf8")).toBe(openApiText());
  });
});

describe("the REST page", () => {
  it("has a section for every route", () => {
    const md = doc("api");
    const missing = documented().filter((r) => {
      const [method, p] = r.split(" ") as [string, string];
      return !md.includes(`\`${method} ${openApiPath(p)}\``);
    });
    expect(missing).toEqual([]);
  });
});

describe("the MCP page", () => {
  async function tools(scopes: ("tasks:read" | "tasks:write")[]) {
    const p = await api.project(`D${scopes.length}${Math.floor(Math.random() * 90 + 10)}`.slice(0, 5));
    const { key } = await createAgentKey(api.h.db, api.workspaceId, { name: "docs-check", projectIds: [p.id], scopes }, { pepper: PEPPER, now: () => api.clock.t, createdBy: api.ids.owner });
    const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${key}` } });
      return api.app.request(req, undefined, { incoming: { socket: { remoteAddress: "203.0.113.9" } } });
    };
    const transport = new StreamableHTTPClientTransport(new URL("http://jade.test/mcp"), { fetch: fetcher as typeof fetch });
    const client = new Client({ name: "docs-test", version: "1" });
    await client.connect(transport);
    const list = (await client.listTools()).tools;
    await client.close();
    return list;
  }

  /** The text of the page from `### name` to the next heading of level 2 or 3. */
  const section = (md: string, name: string) => {
    const start = md.indexOf(`\n### ${name}\n`);
    if (start < 0) return null;
    const rest = md.slice(start + 1);
    const end = rest.slice(4).search(/\n#{2,3} /);
    return end < 0 ? rest : rest.slice(0, end + 4);
  };

  it("documents every tool and every argument, and no tool that doesn't exist", async () => {
    const md = doc("mcp");
    const all = await tools(["tasks:read", "tasks:write"]);
    expect(all).toHaveLength(23);
    for (const t of all) {
      const sec = section(md, t.name);
      expect(sec, `### ${t.name}`).not.toBeNull();
      const props = Object.keys((t.inputSchema as { properties?: Record<string, unknown> }).properties ?? {});
      for (const p of props) expect(sec!, `${t.name}.${p}`).toContain(`| \`${p}\` |`);
      const required = (t.inputSchema as { required?: string[] }).required ?? [];
      for (const p of required) expect(sec!, `${t.name}.${p} is required`).toMatch(new RegExp(`\\| \`${p}\` \\| [^|]+ \\| yes \\|`));
      if (!props.length) expect(sec!, t.name).toContain("Arguments: none.");
    }
    const headed = [...md.matchAll(/\n### ([a-z_]+)\n/g)].map((m) => m[1]).sort();
    expect(headed).toEqual(all.map((t) => t.name).sort());
  });

  it("lists the read tools a read-only key gets", async () => {
    const md = doc("mcp");
    const read = (await tools(["tasks:read"])).map((t) => t.name);
    const row = md.split("\n").find((l) => l.startsWith("| `tasks:read` |"))!;
    expect([...row.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]).filter((n) => n !== "tasks").sort()).toEqual([...read].sort());
  });
});

describe("the webhook verification snippets", () => {
  const md = doc("webhooks");
  const block = (lang: string, marker: string) => {
    const re = new RegExp("```" + lang + "\\n([\\s\\S]*?)\\n```", "g");
    for (const m of md.matchAll(re)) if (m[1]!.includes(marker)) return m[1]!;
    throw new Error(`no ${lang} block with ${marker}`);
  };
  const secret = "whsec_test-secret-0123456789";
  // Multi-byte text, so a snippet that decodes the body per chunk or re-serialises it would fail.
  const body = Buffer.from(JSON.stringify({ id: "d1", event: "task.completed", task: { ref: "ORB-12", title: "Café · Claude — naïve “quotes”" } }), "utf8");
  const now = Math.floor(Date.now() / 1000);
  const header = signatureHeader(secret, now, body.toString("utf8"));

  it("Node: accepts a real signature over the raw bytes, refuses a changed body, an old timestamp and a wrong secret", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jade-docs-"));
    const file = path.join(dir, "verify.mjs");
    writeFileSync(file, block("js", "export function verify"));
    const { verify } = (await import(pathToFileURL(file).href)) as { verify: (s: string, h: string | undefined, b: Buffer) => boolean };
    expect(verify(secret, header, body)).toBe(true);
    expect(verify(secret, header, Buffer.concat([body, Buffer.from(" ")]))).toBe(false);
    expect(verify("whsec_other", header, body)).toBe(false);
    expect(verify(secret, signatureHeader(secret, now - 600, body.toString("utf8")), body)).toBe(false);
    expect(verify(secret, undefined, body)).toBe(false);
    expect(verify(secret, `t=${now},v1=nothex`, body)).toBe(false);
    // Non-ASCII headers are refused, never thrown on: other scripts' digits, accented hex, a superscript.
    for (const h of nonAscii) expect(verify(secret, h, body), h).toBe(false);
  });

  const v1 = header.split("v1=")[1]!;
  /** Same time and signature, written with characters a careless parser accepts (Python's isdigit, str compare). */
  const nonAscii = [
    `t=${String(now).replace(/[0-9]/g, (d) => String.fromCharCode(0x0660 + Number(d)))},v1=${v1}`,
    `t=${now},v1=${v1.slice(0, -1)}é`,
    `t=${now}²,v1=${v1}`,
    `t=${now},v1=${v1.toUpperCase()}`,
    `t=${now},v1=ａ${v1.slice(1)}`,
  ];

  const python = (() => {
    try {
      execFileSync("python3", ["-c", "import sys; assert sys.version_info >= (3, 10)"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  })();

  it.skipIf(!python)("Python: the same checks", () => {
    const code = `${block("python", "def verify")}

import sys, json
args = json.loads(sys.argv[1])
body = bytes.fromhex(args["body"])
print(json.dumps([
    verify(args["secret"], args["header"], body),
    verify(args["secret"], args["header"], body + b" "),
    verify("whsec_other", args["header"], body),
    verify(args["secret"], args["old"], body),
    verify(args["secret"], None, body),
    [verify(args["secret"], h, body) for h in args["nonAscii"]],
]))
`;
    const out = execFileSync("python3", ["-I", "-c", code, JSON.stringify({ secret, header, old: signatureHeader(secret, now - 600, body.toString("utf8")), body: body.toString("hex"), nonAscii })], { encoding: "utf8" });
    expect(JSON.parse(out)).toEqual([true, false, false, false, false, nonAscii.map(() => false)]);
  });

  it("names every event the server sends", () => {
    for (const e of [...WEBHOOK_EVENTS, "webhook.test"]) expect(md).toContain(`| \`${e}\` |`);
  });
});
