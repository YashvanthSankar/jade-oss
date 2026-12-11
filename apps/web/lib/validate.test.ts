import { describe, expect, it } from "vitest";
import { isCommittableDate, isHttpUrl } from "./validate";

describe("drawer input checks", () => {
  it("a date being typed is not saved until its year is real", () => {
    for (const v of ["0002-12-10", "0020-12-10", "0202-12-10", "1899-12-31", "2027-12", "garbage"]) expect(isCommittableDate(v), v).toBe(false);
    for (const v of ["2027-12-10", "1900-01-01", ""]) expect(isCommittableDate(v), v).toBe(true);
  });
  it("only http(s) links are clickable", () => {
    expect(isHttpUrl("https://relay.link/docs")).toBe(true);
    expect(isHttpUrl("http://localhost:3000")).toBe(true);
    for (const u of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "relay.link"]) expect(isHttpUrl(u), u).toBe(false);
  });
});
