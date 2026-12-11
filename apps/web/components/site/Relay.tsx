import { Icon } from "@/components/ui/Icon";

/** Two terminals and the checkpoint between them (the handoff act, from the approved page). Static. */
export function Relay() {
  return (
    <div className="relay" data-rise="" style={{ "--i": 1 } as React.CSSProperties}>
      <div className="term term--a">
        <div className="term__bar">
          <i />
          Claude Code · orbit-app
        </div>
        <pre>
          <span className="mut">› ORB-142 Migrate sessions table</span>
          {"\n✓ add sessions_v2 table\n✓ backfill 1.2M rows\n✓ dual-write in api/sessions.ts\n"}
          <span className="warn">session limit reached</span>
          {"\n"}
          <span className="ok">checkpoint saved · step 4 of 7</span>
        </pre>
      </div>
      <div className="packet" aria-hidden="true">
        <span>
          <Icon name="bookmark" size={13} />
          checkpoint · step 4 of 7
        </span>
      </div>
      <div className="term term--b">
        <div className="term__bar">
          <i />
          Codex · orbit-app
        </div>
        <pre>
          <span className="mut">› resume_task ORB-142</span>
          {"\n"}
          <span className="ok">Resuming at step 5 of 7</span>
          {"\ndone: table, backfill, dual-write\nnext: switch reads, drop old table\nfiles: api/sessions.ts, db/0042.sql\n→ switching reads"}
          <span className="caret" />
        </pre>
      </div>
    </div>
  );
}
