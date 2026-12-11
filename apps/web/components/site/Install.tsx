import { JADECTL, PLUGIN } from "@/lib/site/links";
import { CodeCopy } from "./Copy";

const r = (i: number) => ({ "--i": i }) as React.CSSProperties;

/** "Two minutes. One line." (Task 29; redesign Task 9): three steps and the terminal, with this server's address. */
export function Install({ origin, command }: { origin: string; command: string }) {
  return (
    <section className="frame inst" id="install" aria-labelledby="inst-h">
      <div>
        <p className="eyebrow" data-rise="">
          03 · Setup
        </p>
        <h2 className="h2" id="inst-h" data-rise="">
          Two minutes. One line.
        </h2>
        <ol className="steps3" data-rise="" style={r(1)}>
          <li>
            <b>Create a key</b> in Jade for the projects that agent may touch.
          </li>
          <li>
            <b>Add Jade</b> to Claude Code, Codex, Cursor or any MCP client.
          </li>
          <li>
            <b>Say “take the next task”.</b> The agent claims, reads memory, and works.
          </li>
        </ol>
        <p className="small" data-rise="" style={r(2)}>
          Prefer HTTP? Every MCP tool has a REST twin, with an{" "}
          <a className="link" href="/docs/api">
            OpenAPI spec
          </a>{" "}
          and signed webhooks. Agents can read{" "}
          <a className="link" href="/llms.txt">
            <code>/llms.txt</code>
          </a>
          .
        </p>
        <div className="code" data-rise="" style={{ ...r(3), marginTop: 24 }}>
          <div className="code__bar">
            <span>Claude Code plugin</span>
            <CodeCopy text={PLUGIN.addCommand} />
          </div>
          <pre>{PLUGIN.addCommand}</pre>
          <div className="code__bar">
            <span>then</span>
            <CodeCopy text={PLUGIN.installCommand} />
          </div>
          <pre>{PLUGIN.installCommand}</pre>
          <p className="code__oss">
            Every session starts briefed. Nothing to change in how you work.{" "}
            <a className="link" href="/docs/claude-code-plugin">
              How it works
            </a>{" "}
            ·{" "}
            <a className="link" href={PLUGIN.repo} rel="noopener">
              GitHub
            </a>
          </p>
        </div>
      </div>
      <div className="code" data-rise="" style={r(1)}>
        <div className="code__bar">
          <span>terminal</span>
          <CodeCopy text={command} />
        </div>
        <pre>
          <span className="mut"># connect Claude Code</span>
          {`\nclaude mcp add --transport http jade \\\n  ${origin}/mcp \\\n  --header "Authorization: Bearer $JADE_KEY"\n\n`}
          <span className="mut"># then, in any session</span>
          {"\n"}
          <span className="ok">›</span>
          {" take the next task in orbit-app\n\n"}
          <span className="mut">{"next_task → ORB-151 · claimed · lease 2h\nmemory: 3 rules, 2 gotchas, 4 facts\ncheckpoint: none, starting fresh"}</span>
        </pre>
        <p className="code__oss">
          Open source (MIT): <code>npx jadectl connect</code> —{" "}
          <a className="link" href={JADECTL.repo} rel="noopener">
            GitHub
          </a>{" "}
          ·{" "}
          <a className="link" href={JADECTL.npm} rel="noopener">
            npm
          </a>
        </p>
      </div>
    </section>
  );
}
