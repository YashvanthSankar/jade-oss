import { OG_SIZE, ogCard } from "@/lib/site/og";

export const alt = "Jade handoff: any agent resumes from the last checkpoint.";
export const size = OG_SIZE;
export const contentType = "image/png";

export default function OpengraphImage() {
  return ogCard({ kicker: "03 · Handoff", title: "The session ran out. The work didn’t." });
}
