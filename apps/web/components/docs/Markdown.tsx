import Link from "next/link";
import type { ReactNode } from "react";
import { highlight, LANG_LABEL } from "@/lib/docs/highlight";
import { type Block, type Inline, plainText } from "@/lib/docs/markdown";
import { CodeFrame } from "./CodeFrame";
import s from "./docs.module.css";

/** Renders the docs' Markdown tree as React elements (server side). No HTML strings. */

const TOKEN_CLASS: Record<string, string | undefined> = {
  comment: s.tC,
  string: s.tS,
  keyword: s.tK,
  number: s.tN,
  property: s.tP,
  variable: s.tV,
  command: s.tF,
  punct: s.tX,
};

/** Internal pages go through next/link; files (/llms.txt, /openapi.json, *.md) and other sites are plain links. */
function DocLink({ href, children }: { href: string; children: ReactNode }) {
  const internalPage = href.startsWith("/docs") && !/\.md(#|$)/.test(href);
  if (internalPage || href.startsWith("#")) return <Link href={href}>{children}</Link>;
  if (/^https?:\/\//.test(href)) {
    return (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  }
  return <a href={href}>{children}</a>;
}

/** Typographer's quotes for prose ("…" → “…”, it's → it’s). Code is never touched; the Markdown keeps straight quotes. */
export function smarten(text: string): string {
  return text.replace(/(^|[\s([{—-])"/g, "$1\u201c").replace(/"/g, "\u201d").replace(/(^|[\s([{—-])'/g, "$1\u2018").replace(/'/g, "\u2019");
}

export function Inlines({ nodes }: { nodes: Inline[] }) {
  return (
    <>
      {nodes.map((n, i) => {
        switch (n.type) {
          case "text":
            return smarten(n.value);
          case "code":
            return <code key={i}>{n.value}</code>;
          case "strong":
            return (
              <strong key={i}>
                <Inlines nodes={n.children} />
              </strong>
            );
          case "em":
            return (
              <em key={i}>
                <Inlines nodes={n.children} />
              </em>
            );
          case "link":
            return (
              <DocLink key={i} href={n.href}>
                <Inlines nodes={n.children} />
              </DocLink>
            );
        }
      })}
    </>
  );
}

function Code({ lang, value }: { lang: string; value: string }) {
  const tokens = highlight(value, lang);
  return (
    <CodeFrame code={value} label={LANG_LABEL[lang] ?? lang.toUpperCase()}>
      <pre className={s.pre} data-lang={lang}>
        <code>
          {tokens.map((t, i) =>
            t.kind === "plain" ? (
              t.text
            ) : (
              <span key={i} className={TOKEN_CLASS[t.kind]}>
                {t.text}
              </span>
            ),
          )}
        </code>
      </pre>
    </CodeFrame>
  );
}

/** A heading that is a tool or field name (claim_task), set in the code face. */
export const isIdent = (text: string) => /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(text);

const CALLOUT_LABEL = { note: "Note", tip: "Tip", warning: "Important" } as const;

/** A list item that is a single paragraph renders tight (no <p>), like GitHub. */
function Item({ blocks }: { blocks: Block[] }) {
  if (blocks.length >= 1 && blocks[0]!.type === "paragraph") {
    const [first, ...rest] = blocks;
    return (
      <li>
        <Inlines nodes={(first as Extract<Block, { type: "paragraph" }>).children} />
        {rest.length > 0 && <Blocks blocks={rest} />}
      </li>
    );
  }
  return (
    <li>
      <Blocks blocks={blocks} />
    </li>
  );
}

export function Blocks({ blocks }: { blocks: Block[] }) {
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.type) {
          case "heading": {
            const Tag = `h${Math.min(b.depth, 4)}` as "h2";
            if (b.depth === 1) return null; // the page header shows the title
            return (
              <Tag key={i} id={b.id} className={`${s.h} ${isIdent(b.text) ? s.hCode : ""}`}>
                <Inlines nodes={b.children} />
                <a className={s.anchor} href={`#${b.id}`} aria-label={`Link to ${b.text}`}>
                  #
                </a>
              </Tag>
            );
          }
          case "paragraph":
            return (
              <p key={i}>
                <Inlines nodes={b.children} />
              </p>
            );
          case "code":
            return <Code key={i} lang={b.lang} value={b.value} />;
          case "table":
            return (
              <div key={i} className={s.tableWrap} tabIndex={0} role="region" aria-label="Table">
                <table>
                  <thead>
                    <tr>
                      {b.head.map((c, j) => (
                        <th key={j} style={b.align[j] ? { textAlign: b.align[j]! } : undefined}>
                          <Inlines nodes={c} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, k) => (
                      <tr key={k}>
                        {r.map((c, j) => (
                          <td key={j} className={plainText(c).length <= 14 ? s.nw : undefined} style={b.align[j] ? { textAlign: b.align[j]! } : undefined}>
                            <Inlines nodes={c} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "list": {
            const items = b.items.map((it, j) => <Item key={j} blocks={it} />);
            return b.ordered ? (
              <ol key={i} start={b.start !== 1 ? b.start : undefined}>
                {items}
              </ol>
            ) : (
              <ul key={i}>{items}</ul>
            );
          }
          case "quote":
            return (
              <blockquote key={i}>
                <Blocks blocks={b.children} />
              </blockquote>
            );
          case "callout":
            return (
              <aside key={i} className={`${s.callout} ${s[b.kind] ?? ""}`} role="note">
                <div className={s.calloutLabel}>{CALLOUT_LABEL[b.kind]}</div>
                <Blocks blocks={b.children} />
              </aside>
            );
          case "rule":
            return <hr key={i} />;
        }
      })}
    </>
  );
}
