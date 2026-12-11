import { OG_SIZE, ogCard } from "@/lib/site/og";

export const alt = "Jade mission control: every agent on one screen.";
export const size = OG_SIZE;
export const contentType = "image/png";

export default function OpengraphImage() {
  return ogCard({ kicker: "04 · Mission control", title: "Every agent. One screen. Your call." });
}
