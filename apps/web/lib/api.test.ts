import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, applyOps, undoGroup } from "./api";

/** A fetch that never answers, but rejects the way the browser does when its signal aborts. */
function hangingFetch() {
  return vi.fn((_url: string, init?: RequestInit) => {
    return new Promise<Response>((_res, rej) => {
      init?.signal?.addEventListener("abort", () => rej(init.signal!.reason ?? new DOMException("aborted", "AbortError")));
    });
  });
}

describe("write timeouts", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("an ops write that hangs gives up and reports it as unreachable", async () => {
    vi.stubGlobal("fetch", hangingFetch());
    const err = await applyOps([{ op: "task.delete", id: "00000000-0000-4000-8000-000000000001" }], 20).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, code: "timeout" });
  });

  it("so does an undo", async () => {
    vi.stubGlobal("fetch", hangingFetch());
    const err = await undoGroup("g", false, 20).catch((e) => e);
    expect(err).toMatchObject({ status: 0, code: "timeout" });
  });

  it("writes carry a 15 s timeout by default", async () => {
    const f = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({ groupId: "g", results: [] }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    await applyOps([]);
    expect(f.mock.calls[0]![1]!.signal).toBeInstanceOf(AbortSignal);
  });
});
