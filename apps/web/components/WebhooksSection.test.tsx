import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiError, type WebhookView } from "@/lib/api";
import { emptyHookForm, hookFormFrom, hookFormView, hookPatch, needsRestoreHint, QUERY_TOKEN_HINT, RESTORE_HINT, webhookError } from "@/lib/webhooks";
import { CreatePanel, DeliveryLog, EditPanel, HookRow, OwnerWebhooks, SecretReveal } from "./WebhooksSection";

const noop = () => {};
const hook = (over: Partial<WebhookView> = {}): WebhookView => ({
  id: "h1",
  url: "https://hooks.example.com/jade?token=abc",
  host: "hooks.example.com",
  events: ["task.created", "task.completed"],
  active: true,
  headerName: "Authorization",
  createdAt: "2026-12-09T10:00:00Z",
  updatedAt: "2026-12-09T10:00:00Z",
  lastDelivery: { status: "failed", statusCode: null, errorClass: "timeout", at: "2026-12-09T10:05:00Z", event: "task.created" },
  ...over,
});
const row = (h: WebhookView) =>
  renderToStaticMarkup(
    <table>
      <tbody>
        <HookRow hook={h} now={Date.parse("2026-12-09T10:07:00Z")} onChanged={noop} onRemoved={noop} onOpenLog={noop} />
      </tbody>
    </table>,
  );

describe("Settings → Webhooks", () => {
  it("a row: host and path (never the query), events, last delivery, the on/off switch and the actions", () => {
    const html = row(hook());
    expect(html).toContain("hooks.example.com");
    expect(html).toContain("/jade");
    expect(html).not.toContain("token=abc");
    expect(html).toContain("Task created, Task completed");
    expect(html).toContain("Timed out after 10 s");
    expect(html).toContain('data-tone="bad"');
    expect(html).toContain("2 min ago");
    expect(html).toContain("Sends Authorization");
    expect(html).toMatch(/role="switch"[^>]*aria-checked="true"/);
    expect(html).toContain("Send test");
    expect(html).toContain("Deliveries");
    expect(html).toContain("Delete");
    const off = row(hook({ active: false, lastDelivery: null, headerName: null }));
    expect(off).toMatch(/aria-checked="false"/);
    expect(off).toContain("No deliveries yet");
    expect(off).not.toContain("Sends ");
  });

  it("the create panel asks for a URL, events (catch-all off by default) and an optional header", () => {
    const html = renderToStaticMarkup(<CreatePanel onCancel={noop} onCreated={noop} />);
    expect(html).toMatch(/<label[^>]*for="hook-url"[^>]*>URL<\/label>/);
    expect(html).toContain("task.assigned_to_agent");
    const checked = [...html.matchAll(/<input type="checkbox"( checked="")?/g)].map((m) => !!m[1]);
    expect(checked).toEqual([true, false, true, true, true, false, false, false, false]);
    expect(html).toContain("task.note_added");
    expect(html).toContain("Add a header");
    expect(html).toMatch(/<button type="submit"[^>]*disabled=""/);
  });

  it("the secret is shown once with a copy button and how it signs", () => {
    const html = renderToStaticMarkup(<SecretReveal secret="whsec_abc" host="hooks.example.com" rotated={false} onDone={noop} />);
    expect(html).toContain('data-testid="webhook-secret">whsec_abc<');
    expect(html).toContain("won&#x27;t show it again");
    expect(html).toContain("Jade-Signature: t=…,v1=…");
    expect(renderToStaticMarkup(<SecretReveal secret="whsec_abc" host="h" rotated onDone={noop} />)).toContain("The old secret has stopped working.");
  });

  it("the delivery log sheet opens loading, with Rotate signing secret", () => {
    const html = renderToStaticMarkup(<DeliveryLog hook={hook()} onClose={noop} onRotated={noop} />);
    expect(html).toContain('aria-label="Deliveries for hooks.example.com"');
    expect(html).toContain("Loading…");
    expect(html).toContain("Rotate signing secret");
    expect(html).toContain("Response bodies are never stored");
  });

  it("only the owner sees the section", () => {
    for (const role of ["member", "viewer", "agent", null] as const) expect(renderToStaticMarkup(<OwnerWebhooks role={role} />)).toBe("");
    const html = renderToStaticMarkup(<OwnerWebhooks role="owner" />);
    expect(html).toContain('id="hooks-h"');
    expect(html).toContain("New webhook");
  });

  it("Task deleted without Task updated explains that restores come as Task updated (default events included)", () => {
    expect(needsRestoreHint(emptyHookForm().events)).toBe(true);
    expect(needsRestoreHint(["task.deleted", "task.updated"])).toBe(false);
    expect(needsRestoreHint(["task.created"])).toBe(false);
    const html = renderToStaticMarkup(<CreatePanel onCancel={noop} onCreated={noop} />);
    expect(html).toContain('data-testid="restore-hint"');
    expect(html).toContain(RESTORE_HINT.replace("'", "&#x27;"));
  });

  it("the URL field says tokens go in the custom header, and warns when the URL has a query", () => {
    expect(renderToStaticMarkup(<CreatePanel onCancel={noop} onCreated={noop} />)).toContain("Put a token in the custom header, not in the URL.");
    expect(hookFormView({ ...emptyHookForm(), url: "https://hooks.example.com/in?token=abc" }).queryHint).toBe(true);
    expect(hookFormView({ ...emptyHookForm(), url: "https://hooks.example.com/in" }).queryHint).toBe(false);
    const html = renderToStaticMarkup(<EditPanel hook={hook()} onCancel={noop} onSaved={noop} />);
    expect(html).toContain('data-testid="query-hint"');
    expect(html).toContain(QUERY_TOKEN_HINT);
  });

  it("the edit panel starts from the saved hook, keeps the header unless replaced or removed, and sends only changes", () => {
    const h = hook();
    const html = renderToStaticMarkup(<EditPanel hook={h} onCancel={noop} onSaved={noop} />);
    expect(html).toContain('aria-label="Edit the webhook for hooks.example.com"');
    expect(html).toContain('value="https://hooks.example.com/jade?token=abc"');
    expect(html).toContain('data-testid="kept-header"');
    expect(html).toContain("Replace");
    expect(html).toContain("Save changes");
    // Nothing changed yet: Save is off.
    expect(html).toMatch(/<button type="submit"[^>]*disabled=""/);
    const f = hookFormFrom(h);
    expect(hookPatch(f, h)).toEqual({});
    expect(hookPatch({ ...f, url: " https://hooks.example.com/jade " }, h)).toEqual({ url: "https://hooks.example.com/jade" });
    expect(hookPatch({ ...f, events: ["task.completed", "task.created"] }, h)).toEqual({});
    expect(hookPatch({ ...f, events: ["task.deleted", "task.updated"] }, h)).toEqual({ events: ["task.updated", "task.deleted"] });
    expect(hookPatch({ ...f, keepHeader: false }, h)).toEqual({ header: null });
    expect(hookPatch({ ...f, keepHeader: false, withHeader: true, headerName: "X-Token", headerValue: "v" }, h)).toEqual({ header: { name: "X-Token", value: "v" } });
    // A hook with no header: nothing to remove.
    const bare = hook({ headerName: null });
    expect(hookPatch(hookFormFrom(bare), bare)).toEqual({});
  });

  it("a row offers Edit; Send test is off while the hook is off, and a 409 disabled reads plainly", () => {
    const on = renderToStaticMarkup(
      <table>
        <tbody>
          <HookRow hook={hook()} now={0} onChanged={noop} onRemoved={noop} onOpenLog={noop} onEdit={noop} />
        </tbody>
      </table>,
    );
    expect(on).toContain('aria-label="Edit the webhook for hooks.example.com"');
    expect(on).not.toMatch(/<button[^>]*disabled=""[^>]*>Send test/);
    const off = row(hook({ active: false }));
    expect(off).toMatch(/<button[^>]*disabled=""[^>]*>Send test/);
    expect(webhookError(new ApiError(409, "conflict", { body: { error: "conflict", code: "disabled" } }))).toBe("This webhook is off. Turn it on first.");
  });
});

