import { OG_SIZE, ogCard } from "@/lib/site/og";

export const alt = "Jade status: a live check of this server.";
export const size = OG_SIZE;
export const contentType = "image/png";

export default function OpengraphImage() {
  return ogCard({ kicker: "Status", title: "Is Jade up right now?" });
}
