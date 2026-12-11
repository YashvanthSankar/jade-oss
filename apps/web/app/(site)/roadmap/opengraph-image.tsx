import { OG_SIZE, ogCard } from "@/lib/site/og";

export const alt = "Jade's roadmap: what is live, and what comes next.";
export const size = OG_SIZE;
export const contentType = "image/png";

export default function OpengraphImage() {
  return ogCard({ kicker: "Roadmap", title: "What is live, and what comes next." });
}
