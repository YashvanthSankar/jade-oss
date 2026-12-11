import Link from "next/link";
import { DocPage } from "@/components/docs/DocPage";
import s from "@/components/docs/docs.module.css";
import { JsonLd } from "@/components/site/JsonLd";
import { docBySlug } from "@/lib/docs/manifest";
import { docJsonLd } from "@/lib/site/docsSchema";
import { docMeta } from "@/lib/site/pages";

export const metadata = docMeta(docBySlug("index")!);

const START = [
  { href: "/docs/quickstart", title: "Quickstart", text: "Your workspace, a project and your first tasks, in five minutes." },
  { href: "/docs/agents", title: "Connect your agents", text: "A key, one command, and Claude Code takes tasks from your list." },
  { href: "/docs/agent-quickstart", title: "Agent quickstart", text: "For the agent itself: authenticate, claim, note, complete." },
  { href: "/docs/api", title: "REST API", text: "Every endpoint, with examples. OpenAPI 3.1 at /openapi.json." },
];

const Arrow = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

export default function DocsHome() {
  return (
    <>
      <JsonLd data={docJsonLd("index")} />
      <DocPage
        slug="index"
        after={
          <ul className={s.start} aria-label="Start here">
            {START.map((x) => (
              <li key={x.href}>
                <Link href={x.href} className={s.startLink}>
                  <span className={s.startTitle}>
                    {x.title}
                    <Arrow />
                  </span>
                  <span className={s.startText}>{x.text}</span>
                </Link>
              </li>
            ))}
          </ul>
        }
      />
    </>
  );
}
