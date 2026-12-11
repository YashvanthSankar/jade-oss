import { OG_SIZE, ogCard } from "@/lib/site/og";

export const alt = "Jade memory: the fix becomes a rule a person approved.";
export const size = OG_SIZE;
export const contentType = "image/png";

export default function OpengraphImage() {
  return ogCard({ kicker: "02 · Memory", title: "It repeated a mistake you fixed last week." });
}
