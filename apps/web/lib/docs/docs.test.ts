import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseQuickAdd } from "@jade/core";
import { describe, expect, it } from "vitest";
import { CLAUDE_MD_SNIPPET } from "../agents";
import { BANNED_HOSTS, bannedHits } from "../site/banned";
import { GUIDES, guideHref } from "../site/guides";
import { blocksText, docsDir, llmsFullTxt, llmsTxt, loadDoc, readDoc, searchIndex } from "./content";
import { highlight } from "./highlight";
import { DOCS, docHref, docMarkdownHref, neighbours } from "./manifest";
import { anchors, links, parseInline, parseMarkdown, slugify, splitRow } from "./markdown";
import { publicOrigin } from "./origin";
import { searchDocs } from "./search";

describe("docs content", () => {
  it("has one Markdown file per page, and no stray files", () => {
    const files = fs.readdirSync(docsDir()).filter((f) => f.endsWith(".md")).sort();
    expect(files).toEqual(DOCS.map((d) => `${d.slug}.md`).sort());
  });

  it("every page starts with its title as the only h1, then a lead paragraph", () => {
    for (const d of DOCS) {
      const blocks = parseMarkdown(readDoc(d.slug));
      expect(blocks[0], d.slug).toMatchObject({ type: "heading", depth: 1, text: d.title });
      expect(blocks.filter((b) => b.type === "heading" && b.depth === 1), d.slug).toHaveLength(1);
      expect(loadDoc(d.slug).lead, d.slug).not.toBeNull();
    }
  });

  it("contains none of the real projects, people or hosts", () => {
    for (const d of DOCS) {
      const md = readDoc(d.slug);
      expect(bannedHits(md), d.slug).toEqual([]);
      for (const h of BANNED_HOSTS) expect(md.includes(h), `${d.slug} contains ${h}`).toBe(false);
    }
    expect(bannedHits(llmsFullTxt("https://jade.example.com"))).toEqual([]);
    expect(bannedHits(fs.readFileSync(path.join(docsDir(), "..", "openapi.json"), "utf8"))).toEqual([]);
  });

  it("every internal link points at a real page and a real heading", () => {
    const pages = new Map(DOCS.map((d) => [docHref(d.slug), anchors(parseMarkdown(readDoc(d.slug)))]));
    // The public site's own pages (Task 28) are linked from the docs too.
    const files = new Set(["/llms.txt", "/llms-full.txt", "/openapi.json", "/pricing", "/security", "/status", "/guides", "/compare", "/roadmap", ...GUIDES.map((g) => guideHref(g.slug)), ...DOCS.map((d) => docMarkdownHref(d.slug))]);
    for (const d of DOCS) {
      for (const href of links(parseMarkdown(readDoc(d.slug)))) {
        if (/^https?:\/\//.test(href)) continue;
        const [p, hash] = href.split("#") as [string, string | undefined];
        const page = p === "" ? docHref(d.slug) : p;
        if (files.has(page)) continue;
        expect(pages.has(page), `${d.slug} links to ${href}`).toBe(true);
        if (hash) expect(pages.get(page)!.has(hash), `${d.slug} links to missing anchor ${href}`).toBe(true);
      }
    }
  });

  it("shows the agent setup snippet exactly as the Agents page offers it", () => {
    expect(readDoc("agents")).toContain(CLAUDE_MD_SNIPPET.trim());
  });

  it("uses the exact Claude Code command from the task", () => {
    expect(readDoc("agents")).toContain('claude mcp add --transport http jade https://jade.example.com/mcp \\\n  --header "Authorization: Bearer jade_live_…"');
  });

  it("the quick-add examples table matches the real parser", () => {
    const md = readDoc("quick-add");
    const section = md.slice(md.indexOf("## Examples"));
    const table = parseMarkdown(section).find((b) => b.type === "table");
    if (table?.type !== "table") throw new Error("no examples table");
    const ctx = {
      projects: [
        { id: "orb", key: "ORB", name: "Orbit" },
        { id: "lum", key: "LUM", name: "Lumen" },
        { id: "hom", key: "HOM", name: "Home" },
        { id: "inb", key: "INB", name: "Inbox" },
      ],
      today: new Date(2026, 11, 9, 10),
      agents: [
        { id: "k1", name: "Claude · orbit-app" },
        { id: "k2", name: "Codex · lumen-api" },
      ],
    };
    const names: Record<string, string> = { orb: "Orbit", lum: "Lumen", hom: "Home" };
    const prio = ["", "Low", "Medium", "High", "Urgent"];
    const day = (iso: string) => {
      const d = new Date(`${iso}T12:00:00`);
      const s = d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }).replace(",", "");
      return d.getFullYear() === 2026 ? s : `${s} ${d.getFullYear()}`;
    };
    expect(table.head.map((c) => blocksText([{ type: "paragraph", children: c }]))).toEqual(["You type", "Jade reads"]);
    expect(table.rows.length).toBeGreaterThanOrEqual(10);
    for (const row of table.rows) {
      const [typed, reads] = row.map((c) => blocksText([{ type: "paragraph", children: c }]).trim());
      const r = parseQuickAdd(typed!, ctx)!;
      const parts = [r.title];
      if (r.projectId) parts.push(names[r.projectId]!);
      if (r.due) parts.push(day(r.due));
      if (r.priority) parts.push(prio[r.priority]!);
      for (const l of r.labels) parts.push(`#${l}`);
      if (r.assignee?.kind === "me") parts.push("for you");
      if (r.assignee?.kind === "agent") parts.push(`for ${r.assignee.name}`);
      expect(reads, typed).toBe(parts.join(" · "));
      // The title is the bold part.
      expect(row[1]![0], typed).toEqual({ type: "strong", children: [{ type: "text", value: r.title }] });
    }
  });
});

describe("markdown", () => {
  it("reads inline code, links, strong and emphasis", () => {
    expect(parseInline("Run `npm test`, then **see [the docs](/docs/api)** and *relax*.")).toEqual([
      { type: "text", value: "Run " },
      { type: "code", value: "npm test" },
      { type: "text", value: ", then " },
      { type: "strong", children: [{ type: "text", value: "see " }, { type: "link", href: "/docs/api", children: [{ type: "text", value: "the docs" }] }] },
      { type: "text", value: " and " },
      { type: "em", children: [{ type: "text", value: "relax" }] },
      { type: "text", value: "." },
    ]);
  });

  it("keeps escaped pipes inside table cells", () => {
    expect(splitRow("| `status` | `todo` \\| `done` | no |")).toEqual(["`status`", "`todo` | `done`", "no"]);
  });

  it("makes GitHub-style heading ids, unique per page", () => {
    expect(slugify("Verify the signature")).toBe("verify-the-signature");
    expect(slugify("`list_projects`")).toBe("list_projects");
    expect(slugify("Undo, receipts and Trash")).toBe("undo-receipts-and-trash");
    const ids = parseMarkdown("## A\n\n## A\n").flatMap((b) => (b.type === "heading" ? [b.id] : []));
    expect(ids).toEqual(["a", "a-1"]);
  });

  it("parses nested lists with code inside an item, callouts and fenced code", () => {
    const blocks = parseMarkdown(
      "1. One\n2. Two:\n\n   ```bash\n   echo hi\n   ```\n\n3. Three\n   - nested\n\n> [!WARNING]\n> **Careful.**\n\n```json\n{ \"a\": 1 }\n```\n",
    );
    expect(blocks[0]).toMatchObject({ type: "list", ordered: true });
    const list = blocks[0] as Extract<(typeof blocks)[number], { type: "list" }>;
    expect(list.items).toHaveLength(3);
    expect(list.items[1]![1]).toEqual({ type: "code", lang: "bash", value: "echo hi" });
    expect(list.items[2]![1]).toMatchObject({ type: "list", ordered: false });
    expect(blocks[1]).toMatchObject({ type: "callout", kind: "warning" });
    expect(blocks[2]).toEqual({ type: "code", lang: "json", value: '{ "a": 1 }' });
  });
});

describe("highlight", () => {
  it("never changes the code, only splits it", () => {
    for (const d of DOCS) {
      for (const b of parseMarkdown(readDoc(d.slug))) {
        if (b.type !== "code") continue;
        expect(highlight(b.value, b.lang).map((t) => t.text).join(""), `${d.slug} ${b.lang}`).toBe(b.value);
      }
    }
  });

  it("marks JSON keys, strings, shell flags and comments", () => {
    expect(highlight('{ "a": "b" }', "json").filter((t) => t.kind !== "plain" && t.kind !== "punct")).toEqual([
      { kind: "property", text: '"a"' },
      { kind: "string", text: '"b"' },
    ]);
    const sh = highlight('curl -H "x" $KEY # hi', "bash");
    expect(sh.map((t) => t.kind)).toEqual(["command", "plain", "variable", "plain", "string", "plain", "variable", "plain", "comment"]);
  });
});

describe("search", () => {
  const index = searchIndex();
  it("finds pages by title first, then headings", () => {
    expect(searchDocs(index, "webhooks")[0]).toMatchObject({ href: "/docs/webhooks", kind: "page" });
    expect(searchDocs(index, "claim_task")[0]).toMatchObject({ href: "/docs/mcp#claim_task", kind: "heading" });
    expect(searchDocs(index, "verify signature")[0]).toMatchObject({ href: "/docs/webhooks#verify-the-signature" });
  });
  it("lists every page when empty, and nothing for nonsense", () => {
    expect(searchDocs(index, "", 100)).toHaveLength(DOCS.length);
    expect(searchDocs(index, "zzqx")).toEqual([]);
  });
});

describe("llms.txt", () => {
  it("lists every page's Markdown address with its description", () => {
    const txt = llmsTxt("https://jade.example.com/");
    expect(txt.startsWith("# Jade\n\n> ")).toBe(true);
    for (const d of DOCS) expect(txt).toContain(`- [${d.title}](https://jade.example.com/docs/${d.slug}.md): ${d.description}`);
  });
  it("llms-full.txt has every page in reading order", () => {
    const full = llmsFullTxt("https://jade.example.com");
    let at = 0;
    for (const d of DOCS) {
      const i = full.indexOf(`# ${d.title}\n`, at);
      expect(i, d.slug).toBeGreaterThan(at - 1);
      at = i;
    }
  });
  it("takes the public origin from the proxy headers", () => {
    const req = (h: Record<string, string>) => new Request("http://0.0.0.0:3000/llms.txt", { headers: h });
    expect(publicOrigin(req({ host: "jade.example.com", "x-forwarded-proto": "https" }))).toBe("https://jade.example.com");
    expect(publicOrigin(req({ host: "localhost:3100", "x-forwarded-proto": "http" }))).toBe("http://localhost:3100");
    expect(publicOrigin(req({ host: "evil.example.com/<script>" }))).toBe("http://0.0.0.0:3000");
  });
});

describe("manifest", () => {
  it("links each page to the next", () => {
    expect(neighbours("index").prev).toBeNull();
    expect(neighbours("index").next?.slug).toBe("quickstart");
    expect(neighbours("changelog").next).toBeNull();
  });
  it("keeps openapi.json next to the docs content", () => {
    expect(fs.existsSync(path.join(docsDir(), "..", "openapi.json"))).toBe(true);
  });
});

describe("the checkpoint hooks (Task 24)", () => {
  const md = readDoc("checkpoints");
  const block = (lang: string, marker: string) => {
    for (const m of md.matchAll(new RegExp("```" + lang + "\\n([\\s\\S]*?)\\n```", "g"))) if (m[1]!.includes(marker)) return m[1]!;
    throw new Error(`no ${lang} block with ${marker}`);
  };
  const hasJq = (() => {
    try {
      execFileSync("jq", ["--version"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  })();

  it("the settings block is valid JSON in Claude Code's hooks shape (PreCompact, SessionStart compact, Stop)", () => {
    const settings = JSON.parse(block("json", '"hooks"')) as { hooks: Record<string, { matcher?: string; hooks: { type: string; command: string }[] }[]> };
    expect(Object.keys(settings.hooks).sort()).toEqual(["PreCompact", "SessionStart", "Stop"]);
    expect(settings.hooks.SessionStart![0]!.matcher).toBe("compact");
    for (const groups of Object.values(settings.hooks)) for (const g of groups) for (const h of g.hooks) expect(h.type).toBe("command");
    expect(settings.hooks.Stop![0]!.hooks[0]!.command).toContain(".claude/hooks/jade-checkpoint.sh");
    expect(JSON.stringify(settings)).not.toMatch(/jade_live_|Bearer/);
  });

  it.skipIf(!hasJq)("the Stop script asks once to checkpoint a claimed task, and stays quiet otherwise", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jade-hook-"));
    const script = path.join(dir, "jade-checkpoint.sh");
    fs.writeFileSync(script, block("bash", "stop_hook_active"));
    const run = (tools: string[], stopHookActive = false) => {
      const transcript = path.join(dir, `t-${Math.random().toString(36).slice(2)}.jsonl`);
      fs.writeFileSync(transcript, tools.map((name) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input: {} }] } })).join("\n"));
      const input = JSON.stringify({ hook_event_name: "Stop", transcript_path: transcript, stop_hook_active: stopHookActive });
      return execFileSync("bash", [script], { input, encoding: "utf8" }).trim();
    };
    const asks = (out: string) => out !== "" && (JSON.parse(out) as { decision?: string; reason?: string }).decision === "block";
    expect(asks(run(["mcp__jade__next_task", "mcp__jade__claim_task"]))).toBe(true);
    expect(JSON.parse(run(["mcp__jade__claim_task", "mcp__jade__add_note_to_task"])).reason).toContain("call checkpoint");
    expect(run(["mcp__jade__claim_task", "mcp__jade__checkpoint"])).toBe("");
    expect(run(["mcp__jade__claim_task", "mcp__jade__complete_task"])).toBe("");
    expect(run(["mcp__jade__claim_task", "mcp__jade__release_task"])).toBe("");
    expect(run(["Bash", "Read"])).toBe("");
    // Already continuing because of this hook: never block again (no loop).
    expect(run(["mcp__jade__claim_task"], true)).toBe("");
  });
});
