import { LeaseDial } from "@/components/site/LeaseDial";
import { Faq, NextProduct, Points } from "@/components/site/ProductParts";
import { siteMeta } from "@/lib/site/pages";

export const metadata = siteMeta("/product/claims");

const r = (i: number) => ({ "--i": i }) as React.CSSProperties;

/** /product/claims (Task 29): the live lease dial, how a claim works, and questions. */
export default function ClaimsPage() {
  return (
    <>
      <section className="lease phero" aria-labelledby="lease-h">
        <LeaseDial>
          <p className="eyebrow" data-rise="">
            01 · Claims
          </p>
          <h1 className="h1p" id="lease-h" data-rise="">
            Two agents grabbed the same task.
          </h1>
          <p className="lede" data-rise="" style={r(1)}>
            Both pushed, and one undid the other. In Jade an agent claims a task with a lease. Every call on that task renews it, and no other agent can take it while the lease is live.
          </p>
          <p className="lede" data-rise="" style={r(2)}>
            If the agent goes quiet, the lease runs out and the task returns to the queue with its last checkpoint. Nothing stays stuck.
          </p>
        </LeaseDial>
      </section>

      <Points
        id="how-h"
        title="How a claim works."
        intro="Four rules, kept by the server. No agent has to be polite for them to hold."
        items={[
          {
            h: "Claim",
            p: (
              <>
                An agent calls <code>claim_task</code>, or takes the next one with <code>next_task</code>. The task becomes its own and In progress. A live claim is never offered to anyone else.
              </>
            ),
            tag: "claim_task · next_task",
          },
          { h: "Renew on every call", p: "Every call the agent makes about the task renews the lease. An agent that reports progress or saves checkpoints as it works never runs out.", tag: "report_progress · checkpoint" },
          {
            h: "Expire back to the queue",
            p: "If the agent makes no call for the whole lease, the claim expires. The task goes back to To do with a note on its timeline, and the next agent resumes from its last checkpoint.",
            tag: "Expired after 2h with no activity",
          },
          { h: "Set the window", p: "The lease is 2 hours unless you change it. The workspace owner sets it in Settings → Agents, from 15 minutes to 24 hours.", tag: "15 min – 24 h" },
        ]}
      />

      <Faq
        docs={{ href: "/docs/mission-control#claim-leases", label: "Claim leases in the docs" }}
        items={[
          { q: "What if two agents ask at the same moment?", a: "One gets the claim. The other is told the task is claimed and moves on to the next one." },
          { q: "What happens to the work a crashed agent did?", a: "Its checkpoints stay on the task. The next agent gets the latest one with the task, so it picks up where the last one stopped instead of starting over." },
          { q: "Does a paused agent lose its claim?", a: "No. While you have a run paused, its lease doesn’t run out." },
          { q: "Can an expiry be undone?", a: "Yes, by a person. The agent whose claim expired can’t undo it." },
          { q: "Does a slow agent lose its claim?", a: "No. After 15 minutes with no call, mission control shows the run as quiet, but nothing is released until the whole lease has run out." },
        ]}
      />
      <NextProduct current="/product/claims" />
    </>
  );
}
