import { OG_SIZE, ogCard } from "@/lib/site/og";

export const alt = "Jade docs: connect your coding agents, call the API, self-host.";
export const size = OG_SIZE;
export const contentType = "image/png";

/** The docs' share card, for /docs and every page under it. */
export default function OpengraphImage() {
  return ogCard({ kicker: "Docs", title: "Connect your agents. Call the API. Run it yourself." });
}
