import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createReceipts } from "@/lib/receipts";
import { ConfirmCard, Receipt } from "./Receipt";

const receipt = { groupId: "g1", summary: "Moved UNS-28 to Mon 14 Dec", entities: [{ type: "task" as const, id: "t1", ref: "UNS-28" }] };

describe("Receipt", () => {
  it("renders the tick, the bold summary, the refs in mono and Undo", () => {
    const html = renderToStaticMarkup(<Receipt receipt={receipt} controller={createReceipts({ undoGroup: async () => ({ ok: true, groupId: "u" }), storage: null })} />);
    expect(html).toContain("<b>Moved UNS-28 to Mon 14 Dec</b>");
    expect(html).toMatch(/class="[^"]*refs[^"]*"[^>]*>(<span>)?UNS-28/);
    expect(html).toContain(">Undo</button>");
    expect(html).toContain('aria-label="Undo: Moved UNS-28 to Mon 14 Dec"');
    expect(html).not.toMatch(/class="[^"]*undone/);
  });

  it("after Undo it reads as undone with Redo; a conflict shows Keep current / Restore", async () => {
    const c = createReceipts({ undoGroup: async () => ({ ok: true, groupId: "u1" }), storage: null });
    await c.toggle("g1");
    const html = renderToStaticMarkup(<Receipt receipt={receipt} controller={c} />);
    expect(html).toMatch(/class="[^"]*receipt[^"]*undone/);
    expect(html).toContain(">Redo</button>");

    const k = createReceipts({ undoGroup: async () => ({ ok: false, conflicts: [] }), storage: null });
    await k.toggle("g1");
    const conflict = renderToStaticMarkup(<Receipt receipt={receipt} controller={k} />);
    expect(conflict).toContain("Someone changed this since.");
    expect(conflict).toContain(">Keep current</button>");
    expect(conflict).toContain(">Restore</button>");
  });

  it("a project receipt names the project", () => {
    const html = renderToStaticMarkup(<Receipt receipt={{ groupId: "g2", summary: "Created project OPS", entities: [{ type: "project", id: "p1" }] }} controller={createReceipts({ undoGroup: async () => ({ ok: true, groupId: "u" }), storage: null })} />);
    expect(html).toContain(">Project</div>");
  });
});

describe("ConfirmCard", () => {
  const card = (state: Parameters<typeof ConfirmCard>[0]["state"], error: string | null = null) =>
    renderToStaticMarkup(<ConfirmCard summary="Delete UNS-2 “Get PayGate live keys”." state={state} error={error} onConfirm={() => {}} onCancel={() => {}} />);
  it("open: the summary with Confirm and Cancel", () => {
    const html = card("open");
    expect(html).toContain("<b>Delete UNS-2 “Get PayGate live keys”.</b>");
    expect(html).toContain(">Confirm</button>");
    expect(html).toContain(">Cancel</button>");
  });
  it("confirming disables both; failed shows the reason and the buttons again", () => {
    expect(card("confirming")).toContain("Confirming…");
    expect(card("confirming").match(/disabled=""/g)).toHaveLength(2);
    const failed = card("failed", "This can't be confirmed any more. Ask again.");
    expect(failed).toContain(">Confirm</button>");
    expect(failed).toContain("This can&#x27;t be confirmed any more. Ask again.");
  });
  it("settled states have no buttons", () => {
    for (const [state, text] of [
      ["done", "Confirmed and done."],
      ["cancelled", "Cancelled. Nothing was changed."],
      ["stale", "Not confirmed. Nothing was changed."],
      ["confirmed", "Confirmed."],
    ] as const) {
      const html = card(state);
      expect(html).toContain(text);
      expect(html).not.toContain("<button");
    }
  });
});
