import { CommandChip } from "@/components/site/Copy";
import { Install } from "@/components/site/Install";
import { JsonLd } from "@/components/site/JsonLd";
import { NowPreview } from "@/components/site/NowPreview";
import { PricingTeaser } from "@/components/site/Pricing";
import { ProductCards } from "@/components/site/ProductCards";
import { RequestAccess } from "@/components/site/RequestAccess";
import { SiteArt } from "@/components/site/SiteArt";
import { Icon } from "@/components/ui/Icon";
import { StateGlyph } from "@/components/ui/StateGlyph";
import { siteHosted } from "@/lib/site/hosted";
import { installCommand, siteOrigin } from "@/lib/site/links";
import { siteMeta } from "@/lib/site/pages";
import { organization, softwareApplication } from "@/lib/site/schema";

/**
 * Home (Task 29; redesign Task 9, mockups/site.html): the hero with the lease drawing, the Now screen (drawn from the
 * app's own parts, fictional data), memory and checkpoints, the four ways agent work goes wrong, setup, pricing (hosted
 * only), then the ink band. A static server-rendered page; the copy chip, the rings, the prices and Request access are
 * the only client islands. Every name, task and person on it is fictional (Orbit, Lumen, Home; Sam).
 */

export const metadata = siteMeta("/");

const d = (i: number) => ({ "--i": i }) as React.CSSProperties;

export default function Home() {
  const hosted = siteHosted();
  const origin = siteOrigin();
  return (
    <>
      <JsonLd data={[softwareApplication(), organization()]} />
      <section className="frame hero" aria-labelledby="hero-h">
        <div className="hero__copy">
          <p className="eyebrow" data-load="" style={d(0)}>
            Mission control for coding agents
          </p>
          <h1 className="display" id="hero-h" data-load="" style={d(1)}>
            Your agents never start from zero.
          </h1>
          <p className="lede" data-load="" style={d(2)}>
            Jade keeps the tasks, memory and checkpoints for every repo. Claude Code, Codex and Cursor claim work, report each step, and ask you when they’re stuck.
          </p>
          <div className="acts" data-load="" style={d(3)}>
            {hosted ? (
              <a className="btn primary lg" href="/signup">
                Start free
              </a>
            ) : (
              <RequestAccess variant="hero" />
            )}
            <CommandChip command={installCommand(origin)} />
          </div>
          <p className="fine" data-load="" style={d(4)}>
            {hosted ? (
              "Free for one person and three projects. No card."
            ) : (
              <>
                Jade is free to run on your own server.{" "}
                <a className="link" href="/docs/self-hosting">
                  Self-hosting
                </a>
              </>
            )}
          </p>
        </div>
        <SiteArt name="lease" eager className="hero__art" alt="A lease dial: each claim holds a task for a set time, renewed on every call." />
      </section>

      <section className="frame preview" id="preview" aria-label="The product">
        <div data-load="" style={d(5)}>
          <NowPreview host={new URL(origin).host} />
        </div>
        <div className="cap">
          <span>The Now screen, with sample data: what waits on you first, then every live agent and its lease.</span>
          <span>Works with Claude Code, Codex, Cursor and any MCP client.</span>
        </div>
      </section>

      <section className="frame feat" aria-labelledby="feat-h">
        <SiteArt name="memory" className="feat__art" alt="A stack of index cards with one marked: the project's memory." />
        <div className="feat__copy">
          <p className="eyebrow" data-rise="">
            01 · Memory and checkpoints
          </p>
          <h2 className="h2" id="feat-h" data-rise="">
            Every run starts where the last one stopped.
          </h2>
          <p className="lede" data-rise="" style={d(1)}>
            Agents save a checkpoint at each step and read the project’s rules before they begin. When a lease runs out, the next agent, or you, picks up from the last checkpoint instead of from scratch.
          </p>
          <div className="snip" data-rise="" style={d(2)} role="group" aria-label="Part of a run timeline">
            <div className="ev">
              <span className="tt">13:12</span>
              <Icon name="memory" size={14} className="ev__i" />
              <span>
                <b>Read Orbit memory</b> · 3 rules
              </span>
            </div>
            <div className="ev">
              <span className="tt">13:52</span>
              <Icon name="bookmark" size={14} className="ev__i ev__cp" />
              <span>
                <b>Checkpoint 3 of 7</b> · Passkey table added
              </span>
            </div>
            <div className="ev">
              <span className="tt">14:00</span>
              <StateGlyph state="waiting_on_you" bare />
              <span>
                <b>Asked you</b> · keep passwords as a fallback?
              </span>
            </div>
          </div>
        </div>
      </section>

      <ProductCards />
      <Install origin={origin} command={installCommand(origin)} />
      {hosted && <PricingTeaser />}
    </>
  );
}
