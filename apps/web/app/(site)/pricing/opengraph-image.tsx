import { OG_SIZE, ogCard } from "@/lib/site/og";

export const alt = "Jade pricing: agents are unlimited, pay for people.";
export const size = OG_SIZE;
export const contentType = "image/png";

export default function OpengraphImage() {
  return ogCard({ kicker: "Pricing", title: "Agents are unlimited. Pay for people." });
}
