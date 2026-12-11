import { OG_SIZE, ogCard } from "@/lib/site/og";

export const alt = "How Jade compares with Linear, GitHub Issues and agent task tools.";
export const size = OG_SIZE;
export const contentType = "image/png";

export default function OpengraphImage() {
  return ogCard({ kicker: "Compare", title: "What each tool is built for." });
}
