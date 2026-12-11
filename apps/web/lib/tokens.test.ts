import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BACKGROUNDS, contrast, FONTS, TEXT_TOKENS, TOKENS, type TokenName } from "./tokens";

const css = fs.readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");
/** The declarations inside the first block that starts with `selector{`. */
function block(selector: string): string {
  const at = css.indexOf(`${selector}{`);
  if (at < 0) throw new Error(`no ${selector} block in globals.css`);
  return css.slice(at, css.indexOf("}", at));
}
const decl = (body: string, name: string) => new RegExp(`--${name}:\\s*([^;]+);`).exec(body)?.[1]?.trim();

describe("contrast", () => {
  it("is the WCAG ratio", () => {
    expect(contrast("#16130f", "#f4f2ee")).toBeGreaterThan(15);
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(contrast("#ffffff", "#777777"), 10);
  });
});

describe.each(["light", "dark"] as const)("%s text tokens", (theme) => {
  for (const fg of TEXT_TOKENS)
    for (const bg of BACKGROUNDS)
      it(`${fg} on ${bg} reads at 4.5:1 or better`, () => {
        expect(contrast(TOKENS[theme][fg], TOKENS[theme][bg])).toBeGreaterThanOrEqual(4.5);
      });
});

describe("globals.css", () => {
  it("declares every light token in :root with the same value", () => {
    const root = block(":root");
    for (const [name, value] of Object.entries(TOKENS.light)) expect(decl(root, name), `--${name}`).toBe(value);
  });
  it("overrides every token that differs in dark, with the same value", () => {
    const dark = block(':root[data-theme="dark"]');
    for (const name of Object.keys(TOKENS.dark) as TokenName[]) {
      if (TOKENS.dark[name] === TOKENS.light[name]) continue;
      expect(decl(dark, name), `--${name}`).toBe(TOKENS.dark[name]);
    }
  });
});

describe("type", () => {
  it("Cal Sans is the display face, used through --font-display; titles track at -0.01em", () => {
    const root = block(":root");
    expect(decl(root, "font-display")).toContain('"Cal Sans"');
    expect(decl(root, "title-track")).toBe(FONTS.title.tracking);
    expect(decl(root, "title-size")).toBe(FONTS.title.size);
  });
});
