/** A typed date is only real once the year is: YYYY-MM-DD with a year of 1900 or later ("" clears). */
export const isCommittableDate = (v: string) => v === "" || (/^\d{4}-\d{2}-\d{2}$/.test(v) && Number(v.slice(0, 4)) >= 1900);

/** Only http(s) links get an href (no javascript:, data: or file:). */
export const isHttpUrl = (u: string) => {
  try {
    const p = new URL(u);
    return p.protocol === "http:" || p.protocol === "https:";
  } catch {
    return false;
  }
};
