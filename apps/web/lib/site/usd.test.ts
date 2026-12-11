import { describe, expect, it } from "vitest";
import { approxUsd, INR_PER_USD } from "./usd";

describe("approxUsd", () => {
  it("turns rupee prices into a rounded, approximate dollar hint", () => {
    expect(INR_PER_USD).toBe(88);
    expect(approxUsd(99_900, "INR")).toBe("~$11");
    expect(approxUsd(79_900, "INR")).toBe("~$9");
    expect(approxUsd(49_900, "INR")).toBe("~$6");
    expect(approxUsd(1_000, "inr")).toBe("~$1");
  });
  it("says nothing for free plans or other currencies", () => {
    expect(approxUsd(0, "INR")).toBeNull();
    expect(approxUsd(1200, "USD")).toBeNull();
  });
});
