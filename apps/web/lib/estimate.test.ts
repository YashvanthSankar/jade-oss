import { describe, expect, it } from "vitest";
import { formatEstimate, parseEstimate } from "./estimate";

describe("estimate", () => {
  it("reads plain words for time", () => {
    expect(parseEstimate("90")).toBe(90);
    expect(parseEstimate("1h 30m")).toBe(90);
    expect(parseEstimate("1.5h")).toBe(90);
    expect(parseEstimate("45 min")).toBe(45);
    expect(parseEstimate("2 hours")).toBe(120);
    expect(parseEstimate("")).toBeNull();
    expect(parseEstimate("soon")).toBeUndefined();
  });
  it("writes it back short", () => {
    expect(formatEstimate(90)).toBe("1h 30m");
    expect(formatEstimate(120)).toBe("2h");
    expect(formatEstimate(45)).toBe("45m");
    expect(formatEstimate(null)).toBe("");
  });
});
