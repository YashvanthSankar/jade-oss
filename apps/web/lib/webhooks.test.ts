import { describe, expect, it } from "vitest";
import { ApiError, type WebhookView } from "./api";
import {
  DEFAULT_EVENTS,
  emptyHookForm,
  endpointLabel,
  eventLabel,
  eventsLabel,
  headerIssue,
  hookBody,
  hookFormView,
  lastDeliveryText,
  resultText,
  validWebhookUrl,
  webhookError,
} from "./webhooks";

const hook = (over: Partial<WebhookView> = {}): WebhookView => ({
  id: "h1",
  url: "https://hooks.example.com/jade?token=abc",
  host: "hooks.example.com",
  events: ["task.created"],
  active: true,
  headerName: null,
  createdAt: "2026-12-09T10:00:00Z",
  updatedAt: "2026-12-09T10:00:00Z",
  lastDelivery: null,
  ...over,
});

describe("webhook form", () => {
  it("checks the URL like the server's first pass: https, or http for localhost only; no credentials or #", () => {
    expect(validWebhookUrl("https://hooks.example.com/x?y=1")).toBe(true);
    expect(validWebhookUrl("http://127.0.0.1:4555/hook")).toBe(true);
    expect(validWebhookUrl("http://hooks.example.com")).toBe(false);
    expect(validWebhookUrl("https://u:p@hooks.example.com")).toBe(false);
    expect(validWebhookUrl("https://hooks.example.com/#x")).toBe(false);
    expect(validWebhookUrl("ftp://x")).toBe(false);
    expect(validWebhookUrl("")).toBe(false);
  });

  it("a custom header is optional; when given its name is a token that isn't one Jade sets, and its value is one line", () => {
    expect(headerIssue("", "")).toBeNull();
    expect(headerIssue("Authorization", "Bearer x")).toBeNull();
    expect(headerIssue("Jade-Signature", "x")).toMatch(/sets/);
    expect(headerIssue("Content-Type", "x")).toMatch(/sets/);
    expect(headerIssue("bad name", "x")).toMatch(/letters/);
    expect(headerIssue("X-Token", "")).toMatch(/value/);
    expect(headerIssue("X-Token", "a\nb")).toMatch(/value/);
  });

  it("starts with every event but the catch-all; needs a URL and an event; sends events in list order", () => {
    const f = emptyHookForm();
    expect(f.events).toEqual(DEFAULT_EVENTS);
    expect(f.events).not.toContain("task.updated");
    expect(hookFormView(f).canCreate).toBe(false);
    const ok = { ...f, url: " https://hooks.example.com/x ", events: ["task.deleted" as const, "task.created" as const] };
    expect(hookFormView(ok).canCreate).toBe(true);
    expect(hookBody(ok)).toEqual({ url: "https://hooks.example.com/x", events: ["task.created", "task.deleted"] });
    expect(hookFormView({ ...ok, events: [] }).canCreate).toBe(false);
    const withHeader = { ...ok, withHeader: true, headerName: "X-Token", headerValue: "s3cret" };
    expect(hookBody(withHeader).header).toEqual({ name: "X-Token", value: "s3cret" });
    expect(hookFormView({ ...withHeader, headerValue: "" }).canCreate).toBe(false);
    // An opened but empty header row sends no header.
    expect(hookBody({ ...ok, withHeader: true }).header).toBeUndefined();
  });
});

describe("webhook words", () => {
  it("events: all, or the picked ones in order", () => {
    expect(
      eventsLabel(["task.created", "task.updated", "task.completed", "task.deleted", "task.assigned_to_agent", "task.note_added", "memory.created", "memory.updated", "memory.status_changed"]),
    ).toBe("All events");
    expect(eventsLabel(["memory.status_changed", "memory.created"])).toBe("Memory added, Memory status");
    expect(eventLabel("task.note_added")).toBe("Note added");
    expect(eventsLabel(["task.deleted", "task.created"])).toBe("Task created, Task deleted");
    expect(eventLabel("webhook.test")).toBe("Test");
    expect(eventLabel("task.assigned_to_agent")).toBe("Given to an agent");
  });

  it("the endpoint shows host and path, never the query (it may hold a token)", () => {
    expect(endpointLabel("https://hooks.example.com/jade?token=abc")).toEqual({ host: "hooks.example.com", path: "/jade" });
    expect(endpointLabel("http://127.0.0.1:4555/")).toEqual({ host: "127.0.0.1:4555", path: "" });
  });

  it("results in a few words", () => {
    expect(resultText({ status: "delivered", statusCode: 204, errorClass: null })).toBe("204 OK");
    expect(resultText({ status: "pending", statusCode: 503, errorClass: "http_status" })).toBe("HTTP 503");
    expect(resultText({ status: "failed", statusCode: null, errorClass: "timeout" })).toBe("Timed out after 10 s");
    expect(resultText({ status: "failed", statusCode: null, errorClass: "blocked" })).toBe("Private address, refused");
    expect(resultText({ status: "pending", statusCode: 302, errorClass: "redirect" })).toBe("302 · Redirect, not followed");
    expect(lastDeliveryText(hook())).toEqual({ tone: "none", text: "No deliveries yet" });
    expect(lastDeliveryText(hook({ lastDelivery: { status: "pending", statusCode: 500, errorClass: "http_status", at: "x", event: "task.created" } }))).toEqual({ tone: "wait", text: "Retrying · HTTP 500" });
    expect(lastDeliveryText(hook({ lastDelivery: { status: "delivered", statusCode: 200, errorClass: null, at: "x", event: "task.created" } }))).toEqual({ tone: "ok", text: "200 OK" });
  });

  it("errors: the server's URL reason as is; plain words otherwise", () => {
    expect(webhookError(new ApiError(400, "validation", { issues: ["url"], body: { message: "That URL points to a private or internal address, which Jade won't call." } }))).toMatch(/private/);
    expect(webhookError(new ApiError(403, "forbidden"))).toMatch(/owner/);
    expect(webhookError(new ApiError(429, "rate_limited"))).toMatch(/Too many/);
    expect(webhookError(new Error("x"), "fallback")).toBe("fallback");
  });
});
