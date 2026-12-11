import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LeaseRing } from "./LeaseRing";

/** The lease ring (redesign Task 4): how much of a claim's lease is left, the one signature motion. */

const T0 = Date.parse("2026-12-10T10:00:00.000Z");
const at = (m: number) => new Date(T0 + m * 60_000).toISOString();

describe("LeaseRing", () => {
  afterEach(() => vi.useRealTimers());

  it("60 of 120 minutes left: half a ring, 'Lease: 1h left'", () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const html = renderToStaticMarkup(<LeaseRing expiresAt={at(60)} leaseMinutes={120} />);
    expect(html).toContain('aria-label="Lease: 1h left"');
    expect(html).toContain('data-fraction="0.5"');
    expect(html).toContain('stroke-dasharray="50 100"');
  });

  it("an expired lease reads 'Lease expired' and draws no arc", () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const html = renderToStaticMarkup(<LeaseRing expiresAt={at(-1)} leaseMinutes={120} />);
    expect(html).toContain('aria-label="Lease expired"');
    expect(html).toContain('data-fraction="0"');
  });

  it("under a fifth left it turns amber; held for you is amber; paused is quiet", () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    expect(renderToStaticMarkup(<LeaseRing expiresAt={at(10)} leaseMinutes={120} />)).toContain('data-tone="warn"');
    expect(renderToStaticMarkup(<LeaseRing expiresAt={at(100)} leaseMinutes={120} tone="held" />)).toContain('data-tone="warn"');
    expect(renderToStaticMarkup(<LeaseRing expiresAt={at(100)} leaseMinutes={120} tone="paused" />)).toContain('data-tone="off"');
    expect(renderToStaticMarkup(<LeaseRing expiresAt={at(100)} leaseMinutes={120} />)).toContain('data-tone="live"');
  });
});
