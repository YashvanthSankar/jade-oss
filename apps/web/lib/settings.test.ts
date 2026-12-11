import { describe, expect, it } from "vitest";
import { ApiError, type AiSettings } from "./api";
import { formView, initialForm, saveBody, testBody, testRequestError, testResultState, validBaseUrl, validKey, validModel, withProvider } from "./settings";

const set: AiSettings = { provider: "anthropic", model: "claude-sonnet-5-5", hasKey: true, keyHint: "WXYZ" };
const none: AiSettings = { provider: null, model: null, hasKey: false };

describe("the AI settings form", () => {
  it("members and viewers are read-only and see what is set (no hint)", () => {
    const member: AiSettings = { provider: "anthropic", model: "claude-opus-5-5", hasKey: true };
    for (const role of ["member", "viewer"] as const) {
      const v = formView(member, role, initialForm(member));
      expect(v.readOnly).toBe(true);
      expect(v.canSave).toBe(false);
      expect(v.status).toBe("Anthropic · claude-opus-5-5");
    }
    expect(formView(none, "member", initialForm(none)).status).toBe("Not set up");
  });

  it("owner with a key set: the hint shows, model-only changes need no key", () => {
    const f = initialForm(set);
    const v = formView(set, "owner", f);
    expect(v).toMatchObject({ readOnly: false, showHint: true, needsKey: false, dirty: false, canSave: false, status: "Anthropic · claude-sonnet-5-5" });
    const opus = { ...f, model: "claude-opus-5-5" };
    expect(formView(set, "owner", opus)).toMatchObject({ dirty: true, canSave: true });
    expect(saveBody(opus)).toEqual({ provider: "anthropic", model: "claude-opus-5-5" });
  });

  it("Replace asks for a new key; switching provider needs its own key and drops the old model id", () => {
    const f = initialForm(set);
    expect(formView(set, "owner", { ...f, replacing: true })).toMatchObject({ showHint: false, needsKey: true, canSave: false });
    expect(formView(set, "owner", { ...f, replacing: true, apiKey: "sk-ant-new-key-1234" })).toMatchObject({ canSave: true });
    const openai = withProvider(f, set, "openai");
    expect(openai.model).toBe("");
    expect(formView(set, "owner", openai)).toMatchObject({ needsKey: true, showHint: false, modelOk: false, canSave: false });
    const ok = { ...openai, model: "gpt-5", apiKey: "sk-proj-1234567890" };
    expect(formView(set, "owner", ok).canSave).toBe(true);
    expect(saveBody(ok)).toEqual({ provider: "openai", model: "gpt-5", apiKey: "sk-proj-1234567890" });
    expect(withProvider(openai, set, "anthropic").model).toBe("claude-sonnet-5-5");
  });

  it("no key yet, or provider and model null after removal: starts from Anthropic's suggested model and needs a key", () => {
    const f = initialForm(none);
    expect(f).toEqual({ provider: "anthropic", model: "claude-sonnet-5-5", apiKey: "", baseUrl: "", replacing: false });
    const v = formView(none, "owner", f);
    expect(v).toMatchObject({ showHint: false, needsKey: true, canSave: false, status: "Not set up" });
    expect(formView(none, "owner", { ...f, apiKey: "short" }).canSave).toBe(false);
    expect(formView(none, "owner", { ...f, apiKey: "sk-ant-fake-key-0000" }).canSave).toBe(true);
    expect(initialForm(null).provider).toBe("anthropic");
  });

  it("validates like the server", () => {
    expect(validModel("claude-sonnet-5-5")).toBe(true);
    expect(validModel("models/gemini-2.5-pro")).toBe(true);
    expect(validModel(" has space")).toBe(false);
    expect(validModel("-starts-with-dash")).toBe(false);
    expect(validKey("12345678")).toBe(true);
    expect(validKey("1234 5678")).toBe(false);
    expect(validKey("1234567")).toBe(false);
  });
});

describe("OpenRouter and Custom (Ruling 38)", () => {
  const customSet: AiSettings = { provider: "custom", model: "meta-llama/Llama-3.3-70B", hasKey: true, keyHint: "EFGH", baseUrl: "https://api.together.xyz/v1" };

  it("switching provider shows the Base URL field for Custom, the preset for OpenRouter, and nothing for the rest", () => {
    let f = initialForm(none);
    expect(formView(none, "owner", f).baseUrl).toBe("none");
    f = withProvider(f, none, "openrouter");
    expect(formView(none, "owner", f).baseUrl).toBe("preset");
    expect(f.model).toBe("");
    f = withProvider(f, none, "custom");
    expect(formView(none, "owner", f).baseUrl).toBe("edit");
    f = withProvider({ ...f, baseUrl: "https://api.together.xyz/v1" }, none, "google");
    expect(formView(none, "owner", f).baseUrl).toBe("none");
    expect(withProvider(f, none, "custom").baseUrl).toBe("https://api.together.xyz/v1"); // a typed URL survives a detour
  });

  it("OpenRouter saves with a model and a key, and no base URL", () => {
    const f = { ...withProvider(initialForm(none), none, "openrouter"), model: "anthropic/claude-sonnet-5-5", apiKey: "sk-or-v1-1234567890" };
    expect(formView(none, "owner", f)).toMatchObject({ canSave: true, canTest: true, baseUrlOk: true });
    expect(saveBody(f)).toEqual({ provider: "openrouter", model: "anthropic/claude-sonnet-5-5", apiKey: "sk-or-v1-1234567890" });
  });

  it("Custom needs a valid base URL; the PUT body carries it without a trailing slash", () => {
    const f = { ...withProvider(initialForm(none), none, "custom"), model: "m/x", apiKey: "sk-custom-1234567890" };
    expect(formView(none, "owner", f)).toMatchObject({ baseUrlOk: false, canSave: false, canTest: false });
    const ok = { ...f, baseUrl: "https://api.together.xyz/v1/" };
    expect(formView(none, "owner", ok)).toMatchObject({ baseUrlOk: true, canSave: true, canTest: true });
    expect(saveBody(ok)).toEqual({ provider: "custom", model: "m/x", apiKey: "sk-custom-1234567890", baseUrl: "https://api.together.xyz/v1" });
  });

  it("a stored Custom key is kept for model changes, but a new base URL asks for the key again", () => {
    const f = initialForm(customSet);
    expect(f.baseUrl).toBe("https://api.together.xyz/v1");
    expect(formView(customSet, "owner", f)).toMatchObject({ showHint: true, needsKey: false, dirty: false, canSave: false, canTest: true, keyReason: null });
    expect(formView(customSet, "owner", { ...f, baseUrl: "https://api.together.xyz/v1/" }).dirty).toBe(false);
    const moved = { ...f, baseUrl: "https://other.example.com/v1" };
    expect(formView(customSet, "owner", moved)).toMatchObject({ showHint: false, needsKey: true, keyReason: "baseUrl", canSave: false, canTest: false });
    expect(formView(customSet, "owner", { ...moved, apiKey: "sk-custom-new-123456" }).canSave).toBe(true);
    expect(formView(customSet, "owner", withProvider(f, customSet, "openrouter")).keyReason).toBe("provider");
  });

  it("Test connection tests what is saved when nothing changed, else the form as it stands", () => {
    const f = initialForm(customSet);
    expect(testBody(customSet, "owner", f)).toBeUndefined();
    expect(testBody(customSet, "owner", { ...f, model: "Qwen/Qwen2.5-72B-Instruct" })).toEqual({ provider: "custom", model: "Qwen/Qwen2.5-72B-Instruct", baseUrl: "https://api.together.xyz/v1" });
    expect(formView(none, "owner", initialForm(none)).canTest).toBe(false); // nothing saved, no key typed
    expect(formView(customSet, "member", f).canTest).toBe(false);
  });

  it("Test connection states: ok, the server's clean error, and request failures in plain words", () => {
    expect(testResultState({ ok: true, model: "x/y" })).toEqual({ kind: "ok", model: "x/y" });
    expect(testResultState({ ok: false, error: "Your OpenRouter key was rejected. Check the key and try again." })).toEqual({ kind: "error", text: "Your OpenRouter key was rejected. Check the key and try again." });
    expect(testRequestError(new ApiError(429, "rate_limited"))).toMatch(/Too many tests/);
    expect(testRequestError(new ApiError(400, "validation", { issues: ["baseUrl"], body: { error: "validation", issues: ["baseUrl"], message: "That base URL points to a private or internal address, which Jade won't call." } }))).toMatch(/private or internal/);
    expect(testRequestError(new ApiError(400, "validation", { issues: ["apiKey"] }))).toMatch(/Paste the API key/);
    expect(testRequestError(new ApiError(0, "network"))).toMatch(/Couldn't reach Jade/);
  });

  it("checks base URLs like the server's first pass", () => {
    expect(validBaseUrl("https://api.together.xyz/v1")).toBe(true);
    expect(validBaseUrl("http://localhost:11434/v1")).toBe(true);
    expect(validBaseUrl("http://api.together.xyz/v1")).toBe(false);
    expect(validBaseUrl("https://u:p@x.example.com/v1")).toBe(false);
    expect(validBaseUrl("https://x.example.com/v1?a=1")).toBe(false);
    expect(validBaseUrl("api.together.xyz/v1")).toBe(false);
    expect(validModel("meta-llama/llama-3.3-70b-instruct:free")).toBe(true);
    expect(validModel(`a/${"b".repeat(150)}`)).toBe(true);
  });

  it("members see Custom's provider and model; the host comes from the server", () => {
    const member: AiSettings = { provider: "custom", model: "m/x", hasKey: true, baseUrl: "api.together.xyz" };
    expect(formView(member, "member", initialForm(member))).toMatchObject({ readOnly: true, canSave: false, canTest: false, status: "Custom · m/x" });
  });
});
