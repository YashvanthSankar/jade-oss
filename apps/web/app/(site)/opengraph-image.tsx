import { OG_SIZE, ogCard } from "@/lib/site/og";

export const alt = "Jade: mission control for your coding agents.";
export const size = OG_SIZE;
export const contentType = "image/png";

export default function OpengraphImage() {
  return ogCard({ kicker: "Mission control for coding agents", title: "Your agents never start from zero." });
}
