import { OG_SIZE, ogCard } from "@/lib/site/og";

export const alt = "Jade guides: running coding agents, in practice.";
export const size = OG_SIZE;
export const contentType = "image/png";

export default function OpengraphImage() {
  return ogCard({ kicker: "Guides", title: "Running coding agents, in practice." });
}
