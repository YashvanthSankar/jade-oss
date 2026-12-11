import Link from "next/link";
import { Icon, type IconName } from "@/components/ui/Icon";
import { PRODUCTS } from "@/lib/site/links";
import { Arrow } from "./ProductParts";

/**
 * The home page's four product pages (Task 29; redesign Task 9): the pain, one line on what Jade does about it, and a
 * link to the page. Hairline columns, type only: the pages themselves carry the demos.
 */

/** One line glyph per page, from the app's icon set: the lease clock, the memory book, the hand-off arrow, the agents screen. */
const GLYPH: Record<string, IconName> = { "/product/claims": "now", "/product/memory": "memory", "/product/handoff": "handoff", "/product/mission-control": "agents" };

const ANSWER: Record<string, { line: string; more: string }> = {
  "/product/claims": { line: "An agent claims a task with a lease. Every call renews it, and no other agent can take it while it’s live.", more: "How claims work" },
  "/product/memory": { line: "The fix becomes a rule. It reaches every agent once a person keeps it.", more: "How memory works" },
  "/product/handoff": { line: "Agents save a checkpoint as they work. Any agent in any tool picks up from there.", more: "How handoff works" },
  "/product/mission-control": { line: "See who’s on what, answer their questions, pause, take back, or undo a whole run.", more: "See mission control" },
};

export function ProductCards() {
  return (
    <section className="frame prods" id="product" aria-labelledby="prods-h">
      <div className="sechead">
        <p className="eyebrow" data-rise="">
          02 · The product
        </p>
        <h2 className="h2" id="prods-h" data-rise="">
          Agents forget. Jade doesn’t.
        </h2>
        <p className="lede" data-rise="" style={{ "--i": 1 } as React.CSSProperties}>
          Four ways agent work goes wrong on a real repo, and what Jade does about each.
        </p>
      </div>
      <ol className="cards">
        {PRODUCTS.map((p, i) => {
          const a = ANSWER[p.href]!;
          return (
            <li key={p.href} data-rise="" style={{ "--i": i } as React.CSSProperties}>
              <Link className="card" href={p.href}>
                <span className="eyebrow">
                  <Icon name={GLYPH[p.href]!} size={16} className="card__i" />
                  {p.num} · {p.label}
                </span>
                <span className="card__t">{p.pain}</span>
                <span className="card__p">{a.line}</span>
                <span className="more">
                  {a.more}
                  <Arrow size={14} />
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
