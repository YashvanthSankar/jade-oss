import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DocPage } from "@/components/docs/DocPage";
import { JsonLd } from "@/components/site/JsonLd";
import { DOCS, docBySlug } from "@/lib/docs/manifest";
import { docJsonLd } from "@/lib/site/docsSchema";
import { docMeta } from "@/lib/site/pages";

export const dynamicParams = false;

export function generateStaticParams() {
  return DOCS.filter((d) => d.slug !== "index").map((d) => ({ slug: d.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const doc = docBySlug((await params).slug);
  return doc ? docMeta(doc) : {};
}

export default async function DocsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!docBySlug(slug) || slug === "index") notFound();
  return (
    <>
      <JsonLd data={docJsonLd(slug)} />
      <DocPage slug={slug} />
    </>
  );
}
