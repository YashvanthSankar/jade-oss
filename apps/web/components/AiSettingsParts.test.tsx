import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { formView, initialForm, withProvider } from "@/lib/settings";
import { BaseUrlRow, TestConnection } from "./AiSettingsParts";

const noop = () => {};
const rowFor = (provider: Parameters<typeof withProvider>[2]) => {
  const f = withProvider(initialForm(null), null, provider);
  return renderToStaticMarkup(<BaseUrlRow mode={formView(null, "owner", f).baseUrl} value={f.baseUrl} invalid={false} onChange={noop} />);
};

describe("BaseUrlRow", () => {
  it("switching provider shows the field for Custom, the preset for OpenRouter, and hides it for the rest", () => {
    for (const p of ["anthropic", "openai", "google"] as const) expect(rowFor(p)).toBe("");
    const or = rowFor("openrouter");
    expect(or).toContain("https://openrouter.ai/api/v1");
    expect(or).toContain("Preset for OpenRouter.");
    expect(or).not.toContain("<input");
    const custom = rowFor("custom");
    expect(custom).toMatch(/<label[^>]*for="ai-base-url"[^>]*>Base URL<\/label>/);
    expect(custom).toMatch(/<input[^>]*id="ai-base-url"/);
    expect(custom).toContain('placeholder="https://api.together.xyz/v1"');
    expect(custom).toContain("https://&lt;your-litellm&gt;/v1");
  });

  it("marks an invalid URL", () => {
    expect(renderToStaticMarkup(<BaseUrlRow mode="edit" value="http://x" invalid onChange={noop} />)).toContain('aria-invalid="true"');
  });
});

describe("TestConnection", () => {
  const render = (state: Parameters<typeof TestConnection>[0]["state"], disabled = false) => renderToStaticMarkup(<TestConnection state={state} disabled={disabled} onTest={noop} />);

  it("idle: just the button", () => {
    const html = render({ kind: "idle" });
    expect(html).toMatch(/<button[^>]*>Test connection<\/button>/);
    expect(html).not.toContain("ai-test-result");
    expect(render({ kind: "idle" }, true)).toMatch(/<button[^>]*disabled=""[^>]*>Test connection/);
  });

  it("testing: the button says so and waits", () => {
    expect(render({ kind: "testing" })).toMatch(/<button[^>]*disabled=""[^>]*aria-busy="true"[^>]*>Testing…<\/button>/);
  });

  it("ok shows the model as a status; an error shows the clean text as an alert", () => {
    const ok = render({ kind: "ok", model: "anthropic/claude-sonnet-5-5" });
    expect(ok).toMatch(/role="status"[^>]*>Connected · anthropic\/claude-sonnet-5-5<\/span>/);
    const err = render({ kind: "error", text: "Your OpenRouter key was rejected. Check the key and try again." });
    expect(err).toMatch(/role="alert"[^>]*>Your OpenRouter key was rejected\. Check the key and try again\.<\/span>/);
    expect(err).toMatch(/>Test connection<\/button>/);
  });
});
