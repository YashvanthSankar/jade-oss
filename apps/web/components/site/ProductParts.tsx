import Link from "next/link";
import type { ReactNode } from "react";
import { PRODUCTS } from "@/lib/site/links";

/** The parts every product page (Task 29) shares below its live demo: numbered points, a short FAQ, the next page. */

export const Arrow = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

const rise = (i: number) => ({ "--i": i }) as React.CSSProperties;

export function Points({ id, title, intro, items }: { id: string; title: string; intro?: ReactNode; items: { h: string; p: ReactNode; tag?: string }[] }) {
  return (
    <section className="pts" aria-labelledby={id}>
      <div className="frame">
        <div className="pts__head">
          <h2 className="h2" id={id} data-rise="">
            {title}
          </h2>
          {intro && (
            <p className="lede" data-rise="" style={rise(1)}>
              {intro}
            </p>
          )}
        </div>
        <ol className="pts__grid" data-n={items.length}>
          {items.map((it, i) => (
            <li key={it.h} className="pt" data-rise="" style={rise(i)}>
              <h3>{it.h}</h3>
              <p>{it.p}</p>
              {it.tag && <span className="pt__tag">{it.tag}</span>}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

export function Faq({ items, docs }: { items: { q: string; a: ReactNode }[]; docs?: { href: string; label: string } }) {
  return (
    <section className="faq band" aria-labelledby="faq-h">
      <div className="frame faq__grid">
        <div>
          <h2 className="h2" id="faq-h" data-rise="">
            Questions
          </h2>
          {docs && (
            <a className="more" href={docs.href} data-rise="" style={rise(1)}>
              {docs.label}
              <Arrow />
            </a>
          )}
        </div>
        <dl data-rise="" style={rise(1)}>
          {items.map((f) => (
            <div key={f.q}>
              <dt>{f.q}</dt>
              <dd>{f.a}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

/** A link to the next product page, wrapping round. */
export function NextProduct({ current }: { current: string }) {
  const i = PRODUCTS.findIndex((p) => p.href === current);
  const next = PRODUCTS[(i + 1) % PRODUCTS.length]!;
  return (
    <Link className="nextp" href={next.href} aria-label={`Next: ${next.label}`}>
      <div className="frame nextp__in">
        <div>
          <p className="eyebrow">
            Next · {next.num} · {next.label}
          </p>
          <p className="nextp__t">{next.pain}</p>
        </div>
        <span className="nextp__arrow" aria-hidden="true">
          <Arrow size={26} />
        </span>
      </div>
    </Link>
  );
}
