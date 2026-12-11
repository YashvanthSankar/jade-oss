import { OG_SIZE, ogCard } from "@/lib/site/og";

export const alt = "How Jade protects your workspace.";
export const size = OG_SIZE;
export const contentType = "image/png";

export default function OpengraphImage() {
  return ogCard({ kicker: "Security", title: "Security, in plain words." });
}
