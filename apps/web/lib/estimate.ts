/** "1h 30m", "90m", "90", "1.5h", "2h" → minutes; "" → null; anything else → undefined (not understood). */
export function parseEstimate(text: string): number | null | undefined {
  const s = text.trim().toLowerCase();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  const m = /^(?:(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:utes?|s)?)?)?$/.exec(s);
  if (!m || (m[1] === undefined && m[2] === undefined)) return undefined;
  const total = Math.round(Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0));
  return total > 100_000 ? undefined : total;
}

/** 90 → "1h 30m", 45 → "45m", 120 → "2h", null → "". */
export function formatEstimate(min: number | null): string {
  if (min === null) return "";
  const h = Math.floor(min / 60), m = min % 60;
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}
