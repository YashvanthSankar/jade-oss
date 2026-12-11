import { OG_SIZE, ogCard } from "@/lib/site/og";

export const alt = "Jade claims: two agents never take the same task.";
export const size = OG_SIZE;
export const contentType = "image/png";

export default function OpengraphImage() {
  return ogCard({ kicker: "01 · Claims", title: "Two agents grabbed the same task." });
}
