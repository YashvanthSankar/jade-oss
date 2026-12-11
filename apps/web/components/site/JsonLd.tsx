import { type JsonLd as Data, jsonLdString } from "@/lib/site/schema";

/** Structured data for search engines and assistants (Task 36): one JSON-LD script, rendered on the server. */
export function JsonLd({ data }: { data: Data | Data[] }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdString(data) }} />;
}
