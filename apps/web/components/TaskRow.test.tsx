import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { project, task } from "@/lib/test-fixtures";
import { TaskRow } from "./TaskRow";

const uns = project({ key: "UNS" });

describe("TaskRow agent marker (Ruling 42)", () => {
  const render = (extra: Partial<Parameters<typeof TaskRow>[0]>, t = task(uns, { status: "in_progress", assigneeAgentKeyId: "k1" })) =>
    renderToStaticMarkup(<TaskRow task={t} today="2026-12-09" assignee={{ kind: "agent", name: "Claude" }} {...extra} />);

  it("shows '<agent> is working' for an agent's in-progress task, over a live edit", () => {
    const html = render({ workingAgent: "Claude", liveAgent: "Claude" });
    expect(html).toContain("Claude is working");
    expect(html).not.toContain("is editing");
    expect(html).toMatch(/class="av c"[^>]*title="Claude"/);
  });

  it("falls back to '<agent> is editing' for a live edit, and shows nothing once done", () => {
    expect(render({ liveAgent: "Claude" })).toContain("Claude is editing");
    expect(render({ workingAgent: "Claude" }, task(uns, { status: "done", assigneeAgentKeyId: "k1" }))).not.toContain("is working");
    expect(render({})).not.toContain('data-testid="agent-marker"');
  });
});
