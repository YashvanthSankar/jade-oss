"use client";

import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import p from "@/components/pages.module.css";
import m from "@/components/members.module.css";
import b from "@/components/billing.module.css";

interface Row {
  id: string;
  name: string;
  createdAt: string;
  owners: (string | null)[];
  seats: number;
  state: "free" | "active" | "past_due" | "exempt";
  plan: "pro" | "team" | null;
  exempt: boolean;
  refundDueAt: string | null;
  founderOverflowAt: string | null;
}

interface Attention {
  id: string;
  name: string;
  owners: (string | null)[];
  refundDueAt: string | null;
  founderOverflowAt: string | null;
  pendingCancels: string[];
  manualCancels: string[];
}

/** A discount code (Task 33). */
interface Code {
  code: string;
  maxUses: number;
  uses: number;
  held: number;
  expiresAt: string | null;
  active: boolean;
  state: "on" | "off" | "expired" | "used_up";
}
const CODE_STATE: Record<Code["state"], string> = { on: "On", off: "Off", expired: "Ended", used_up: "Used up" };

const STATE: Record<Row["state"], string> = { free: "Free", active: "Paid", past_due: "Payment failed", exempt: "Exempt" };
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/**
 * Settings → Admin (Task 27): for the person who runs the server. Every workspace, its owners, plan, seats and age,
 * and a switch to mark one exempt (no plan limits, never pays). Read-mostly.
 */
export function AdminPage() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [attention, setAttention] = useState<Attention[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [codes, setCodes] = useState<{ available: boolean; codes: Code[] } | null>(null);
  const [form, setForm] = useState({ code: "", maxUses: "50", ends: "" });
  const [codeError, setCodeError] = useState<string | null>(null);

  const load = () =>
    api
      .get<{ workspaces: Row[]; attention: Attention[] }>("/admin/workspaces")
      .then((r) => {
        setRows(r.workspaces);
        setAttention(r.attention);
      })
      .catch((e) => setError(e instanceof ApiError && e.status === 403 ? "Only the person who runs this server can see this page." : e instanceof ApiError && e.status === 404 ? "This server is self-hosted: there is no billing to manage." : "Couldn't load the workspaces. Try again in a moment."));
  const loadCodes = () =>
    api
      .get<{ available: boolean; codes: Code[] }>("/admin/codes")
      .then(setCodes)
      .catch(() => setCodes(null));
  useEffect(() => {
    void load();
    void loadCodes();
  }, []);

  const createCode = async () => {
    setBusy("code");
    setCodeError(null);
    try {
      // The end date is the end of that day, here.
      const expiresAt = form.ends ? new Date(`${form.ends}T23:59:59`).toISOString() : null;
      await api.post("/admin/codes", { code: form.code.trim(), maxUses: Number(form.maxUses) || 50, expiresAt });
      setForm({ code: "", maxUses: "50", ends: "" });
      await loadCodes();
    } catch (e) {
      const code = e instanceof ApiError ? (e.body as { code?: unknown } | null)?.code : null;
      setCodeError(code === "code_taken" ? "That code already exists." : e instanceof ApiError && e.status === 400 ? "Use 8 to 32 letters, digits or dashes, and at least 1 use." : "Couldn't save that. Try again.");
    } finally {
      setBusy(null);
    }
  };
  const switchCode = async (c: Code) => {
    setBusy(c.code);
    try {
      await api.patch(`/admin/codes/${encodeURIComponent(c.code)}`, { active: !c.active });
      await loadCodes();
    } catch {
      setCodeError("Couldn't save that. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (r: Row) => {
    setBusy(r.id);
    try {
      await api.patch(`/admin/workspaces/${r.id}`, { exempt: !r.exempt });
      await load();
    } catch (e) {
      const code = e instanceof ApiError ? (e.body as { code?: unknown } | null)?.code : null;
      setError(code === "admin_workspace" ? "Your own workspaces are always exempt." : "Couldn't save that. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const refunded = async (r: { id: string }) => {
    setBusy(r.id);
    try {
      await api.patch(`/admin/workspaces/${r.id}`, { refunded: true });
      await load();
    } catch {
      setError("Couldn't save that. Try again.");
    } finally {
      setBusy(null);
    }
  };

  if (error) return <p className={p.err} style={{ marginTop: 24 }}>{error}</p>;
  if (!rows) return <p className={p.help} style={{ marginTop: 24 }}>Loading…</p>;
  return (
    <>
    {attention.length > 0 && (
      <section className={p.section} aria-labelledby="att-h" data-testid="admin-attention">
        <h2 className={p.group} id="att-h">
          Needs you · {attention.length}
        </h2>
        {attention.map((r) => (
          <div className={p.row} key={`att-${r.id}`}>
            <div>
              <div className={p.label}>{r.name}</div>
              <div className={p.desc}>{r.owners.filter(Boolean).join(", ")}</div>
            </div>
            <div className={p.ctrl}>
              {r.manualCancels.map((id) => (
                <div className={p.err} key={id}>
                  Cancel <span className="mono">{id}</span> in Razorpay by hand: Jade couldn&apos;t.
                </div>
              ))}
              {r.pendingCancels.length > 0 && <div className={p.help}>Cancel still pending: Jade keeps trying ({r.pendingCancels.join(", ")}).</div>}
              {r.refundDueAt && (
                <div className={p.inline}>
                  <span className={p.value}>
                    Refund due since {day(r.refundDueAt)}: an older plan was charged{r.pendingCancels.length || r.manualCancels.length ? " (its cancel is not done yet)" : " and cancelled"}. Refund it in Razorpay.
                  </span>
                  <button className={b.toggle} type="button" disabled={busy !== null} onClick={() => void refunded(r)}>
                    Mark refunded
                  </button>
                </div>
              )}
              {r.founderOverflowAt && <div className={p.help}>Charged the founder price on {day(r.founderOverflowAt)} after all 10 places were taken. Kept: it paid.</div>}
            </div>
          </div>
        ))}
      </section>
    )}
    <section className={p.section} aria-labelledby="ws-h">
      <h2 className={p.group} id="ws-h">
        Workspaces · {rows.length}
      </h2>
      <table className={m.table} aria-label="Workspaces">
        <thead>
          <tr>
            <th>Workspace</th>
            <th className={m.hideS}>Owner</th>
            <th>Plan</th>
            <th className={m.hideS}>Seats</th>
            <th className={m.hideS}>Created</th>
            <th>
              <span className="sr-only">Exempt</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} data-workspace={r.name}>
              <td>
                <b style={{ fontWeight: 500, color: "var(--text)" }}>{r.name}</b>
                <div className={m.meta}>{r.owners.filter(Boolean).join(", ")}</div>
              </td>
              <td className={m.hideS}>{r.owners.filter(Boolean).join(", ")}</td>
              <td>
                <span className={b.state}>{r.plan && r.state !== "exempt" ? `${r.plan === "pro" ? "Pro" : "Team"}${r.state === "past_due" ? " · payment failed" : ""}` : STATE[r.state]}</span>
              </td>
              <td className={m.hideS}>{r.seats}</td>
              <td className={m.hideS} style={{ whiteSpace: "nowrap" }}>
                {day(r.createdAt)}
              </td>
              <td>
                <button className={b.toggle} type="button" disabled={busy !== null} onClick={() => void toggle(r)} aria-label={r.exempt ? `Remove exempt from ${r.name}` : `Mark ${r.name} exempt`}>
                  {r.exempt ? "Remove exempt" : "Mark exempt"}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className={p.help} style={{ marginTop: 10 }}>Exempt workspaces have no plan limits and never pay. Your own workspaces are always exempt.</p>
    </section>
    {codes && (
      <section className={p.section} aria-labelledby="codes-h" data-testid="admin-codes">
        <h2 className={p.group} id="codes-h">
          Discount codes
        </h2>
        <div className={p.row}>
          <div>
            <div className={p.label}>New code</div>
            <div className={p.desc}>₹10 for the first month, then normal Pro. One code per workspace. {codes.available ? "" : "Codes need billing set up on this server."}</div>
          </div>
          <div className={p.ctrl}>
            <form
              className={p.inline}
              onSubmit={(e) => {
                e.preventDefault();
                void createCode();
              }}
            >
              <input className={`${p.input} ${p.mono}`} aria-label="Code" placeholder="FRIENDS-2027" value={form.code} maxLength={32} autoComplete="off" spellCheck={false} onChange={(e) => setForm({ ...form, code: e.target.value })} style={{ flex: 2, minWidth: 140 }} />
              <input className={p.input} aria-label="Max uses" type="number" min={1} value={form.maxUses} onChange={(e) => setForm({ ...form, maxUses: e.target.value })} style={{ flex: 1, minWidth: 70, maxWidth: 90 }} />
              <input className={p.input} aria-label="End date (optional)" type="date" value={form.ends} onChange={(e) => setForm({ ...form, ends: e.target.value })} style={{ flex: 1, minWidth: 130, maxWidth: 160 }} />
              <button className="btn" type="submit" disabled={busy !== null || form.code.trim().length < 8}>
                Create code
              </button>
            </form>
            <div className={p.help}>Max uses, then an optional end date.</div>
            {codeError && (
              <div className={p.err} role="alert">
                {codeError}
              </div>
            )}
          </div>
        </div>
        {codes.codes.length > 0 && (
          <table className={m.table} aria-label="Discount codes">
            <thead>
              <tr>
                <th>Code</th>
                <th>Used</th>
                <th className={m.hideS}>Ends</th>
                <th>State</th>
                <th>
                  <span className="sr-only">Switch</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {codes.codes.map((c) => (
                <tr key={c.code} data-code={c.code}>
                  <td className="mono">{c.code}</td>
                  <td>
                    {c.uses} of {c.maxUses}
                    {c.held > 0 && <div className={m.meta}>{c.held} waiting at checkout</div>}
                  </td>
                  <td className={m.hideS}>{c.expiresAt ? day(c.expiresAt) : "—"}</td>
                  <td>
                    <span className={b.state}>{CODE_STATE[c.state]}</span>
                  </td>
                  <td>
                    <button className={b.toggle} type="button" disabled={busy !== null} onClick={() => void switchCode(c)} aria-label={c.active ? `Switch ${c.code} off` : `Switch ${c.code} on`}>
                      {c.active ? "Switch off" : "Switch on"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    )}
    </>
  );
}
