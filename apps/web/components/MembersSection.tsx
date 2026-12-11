"use client";

import { useEffect, useState } from "react";
import {
  ApiError,
  createInvite,
  leaveWorkspace,
  listInvites,
  listMembers,
  removeMember,
  renameWorkspace,
  resendInvite,
  revokeInvite,
  setMemberRole,
  type Invite,
  type Member,
  type Seats,
} from "@/lib/api";
import { refreshAccount, useAccount } from "@/lib/account";
import { billingErrorText, isPlanLimit } from "@/lib/billing";
import { UpgradeLink } from "@/components/UpgradeLink";
import { looksLikeEmail } from "@/lib/accounts";
import { initial } from "@/lib/derive";
import { store, useJade } from "@/lib/store";
import { useEscGuard } from "@/lib/escape";
import p from "@/components/pages.module.css";
import m from "@/components/members.module.css";

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const ROLE_LABEL: Record<Member["role"], string> = { owner: "Owner", member: "Member", viewer: "Viewer" };

/** What a failed member or invite change says. */
export function memberErrorText(e: unknown): string {
  // Billing (Task 27): "Free is for one person. Upgrade to Team to invite people." (Upgrade is added next to it).
  const billing = billingErrorText(e);
  if (billing) return billing;
  if (e instanceof ApiError) {
    const code = (e.body as { code?: unknown } | null)?.code;
    if (code === "last_owner") return "A workspace needs at least one owner. Make someone else an owner first.";
    if (code === "already_member") return "That person is already in this workspace.";
    if (e.code === "email_not_configured") return "This server can't send email yet, so invites can't go out. Set up email first.";
    if (e.code === "email_failed") return "The invite was saved but the email didn't go out. Try Resend.";
    if (e.code === "invite_limit") return "That's the most invites for today. Try again tomorrow.";
    if (e.code === "invite_limit_server") return "Jade is sending a lot of invites right now. Try again in an hour.";
    if (e.status === 429) return "That's a lot of invites. Try again in a while.";
    if (e.status === 400) return "Enter an email address like you@example.com.";
    if (e.status === 403) return "Only owners can do that.";
    if (e.status === 404) return "That person or invite is gone. Reload the page.";
    if (e.status === 0) return "Couldn't reach Jade. Try again.";
  }
  return "Something went wrong. Try again.";
}

/**
 * Settings → Members (Task 26): the workspace's name, everyone in it, and (owners) invites, roles and removal.
 * Everyone may see who is in the workspace; only owners change it. Anyone but the last owner may leave.
 */
export function MembersSection({ show = "all" }: { /** Settings splits it (redesign Task 7): the name on Workspace, the people on Members. */ show?: "all" | "name" | "people" } = {}) {
  const role = useJade((st) => st.role);
  const workspace = useJade((st) => st.workspace);
  const me = useAccount();
  const owner = role === "owner";
  const [members, setMembers] = useState<Member[] | null>(null);
  const [seats, setSeats] = useState<Seats | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [upgrade, setUpgrade] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<Invite["role"]>("member");
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [name, setName] = useState(workspace?.name ?? "");
  const [savedName, setSavedName] = useState(false);
  useEscGuard(!!confirm, () => setConfirm(null));
  useEscGuard(!confirm && (email.trim() !== "" || (owner && name.trim() !== (workspace?.name ?? ""))));

  const load = async () => {
    const [ms, inv] = await Promise.all([listMembers(), owner ? listInvites() : Promise.resolve({ invites: [] as Invite[] })]);
    setMembers(ms.members);
    setSeats(ms.seats);
    setInvites(inv.invites);
  };
  useEffect(() => {
    load().catch(() => setError("Couldn't load the members. Try again in a moment."));
  }, [owner]);
  useEffect(() => setName(workspace?.name ?? ""), [workspace?.name]);

  const run = async (key: string, fn: () => Promise<unknown>, done?: string) => {
    if (busy) return;
    setBusy(key);
    setError(null);
    setUpgrade(false);
    setNote(null);
    try {
      await fn();
      if (done) setNote(done);
      await load();
    } catch (e) {
      setError(memberErrorText(e));
      setUpgrade(isPlanLimit(e));
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  };

  const sendInvite = (e: React.FormEvent) => {
    e.preventDefault();
    if (!looksLikeEmail(email)) return setError("Enter an email address like you@example.com.");
    const to = email.trim().toLowerCase();
    void run("invite", async () => {
      await createInvite(to, inviteRole);
      setEmail("");
    }, `Invite sent to ${to}.`);
  };

  const saveName = async () => {
    if (!name.trim() || name.trim() === workspace?.name) return;
    try {
      const r = await renameWorkspace(name.trim());
      const s = store.getState();
      if (s.workspace) store.setState({ workspace: { ...s.workspace, name: r.name } });
      setSavedName(true);
      setTimeout(() => setSavedName(false), 2400);
      void refreshAccount();
    } catch (e) {
      setError(memberErrorText(e));
    }
  };

  const owners = members?.filter((x) => x.role === "owner").length ?? 0;

  return (
    <section className={p.section} aria-labelledby="members-h" id="members">
      <h2 className={p.group} id="members-h">
        {show === "name" ? "General" : "Members"}
      </h2>
      {show !== "people" && (
        <div className={p.row}>
        <div>
          <div className={p.label} id="wsname-label">
            Workspace name
          </div>
          <div className={p.desc}>Shown in the sidebar and in invites.</div>
        </div>
        <div className={p.ctrl}>
          {owner ? (
            <div className={p.inline}>
              <input className={p.input} aria-labelledby="wsname-label" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void saveName()} style={{ flex: 1 }} />
              <button className="btn" type="button" onClick={() => void saveName()} disabled={!name.trim() || name.trim() === workspace?.name}>
                Rename
              </button>
            </div>
          ) : (
            <div className={p.value}>{workspace?.name}</div>
          )}
          {savedName && <div className={p.saved}>Saved.</div>}
        </div>
        </div>
      )}

      {show !== "name" && owner && (
        <div className={p.row}>
          <div>
            <div className={p.label}>Invite someone</div>
            <div className={p.desc}>They get an email with a link that works once, for 7 days. Members can change tasks; viewers can only look.</div>
          </div>
          <form className={p.ctrl} onSubmit={sendInvite} noValidate>
            <div className={m.invite}>
              <input className={p.input} type="email" aria-label="Email to invite" placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
              <select className={m.role} aria-label="Role for the invite" value={inviteRole} onChange={(e) => setInviteRole(e.target.value as Invite["role"])}>
                <option value="member">Member</option>
                <option value="viewer">Viewer</option>
              </select>
              <button className="btn primary" type="submit" disabled={busy === "invite" || !email.trim()}>
                {busy === "invite" ? "Sending…" : "Send invite"}
              </button>
            </div>
          </form>
        </div>
      )}

      {error && (
        <p className={p.err} role="alert" style={{ paddingTop: 12 }}>
          {error}
          <UpgradeLink show={upgrade} />
        </p>
      )}
      {note && (
        <p className={p.saved} role="status" style={{ paddingTop: 12 }}>
          {note}
        </p>
      )}

      {show !== "name" && members && (
        <table className={m.table} aria-label="Members">
          <thead>
            <tr>
              <th>Name</th>
              <th className={m.hideS}>Email</th>
              <th className={m.hideS}>Joined</th>
              <th>Role</th>
            </tr>
          </thead>
          <tbody>
            {members.map((x) => {
              const lastOwner = x.role === "owner" && owners <= 1;
              return (
                <tr key={x.userId} data-member={x.email ?? x.userId}>
                  <td>
                    <div className={m.who}>
                      <span className="av y">{initial(x.name)}</span>
                      <div style={{ minWidth: 0 }}>
                        <b>
                          {x.name}
                          {x.you && <span className={m.you}>you</span>}
                        </b>
                        <div className={m.meta}>{x.email}</div>
                      </div>
                    </div>
                  </td>
                  <td className={m.hideS}>{x.email}</td>
                  <td className={m.hideS} style={{ whiteSpace: "nowrap" }}>
                    {day(x.joinedAt)}
                  </td>
                  <td>
                    <div className={m.acts}>
                      {owner ? (
                        <select
                          className={m.role}
                          aria-label={`Role for ${x.name}`}
                          value={x.role}
                          disabled={busy !== null || lastOwner}
                          title={lastOwner ? "A workspace needs at least one owner." : undefined}
                          onChange={(e) => void run(`role:${x.userId}`, () => setMemberRole(x.userId, e.target.value as Member["role"]), `${x.name} is now ${ROLE_LABEL[e.target.value as Member["role"]].toLowerCase()}.`)}
                        >
                          <option value="owner">Owner</option>
                          <option value="member">Member</option>
                          <option value="viewer">Viewer</option>
                        </select>
                      ) : (
                        <span>{ROLE_LABEL[x.role]}</span>
                      )}
                      {confirm === x.userId ? (
                        <span className={p.ask}>
                          {x.you ? "Leave this workspace?" : `Remove ${x.name}?`}
                          <button className={p.revoke} type="button" disabled={busy !== null} onClick={() => void (x.you ? leave() : run(`rm:${x.userId}`, () => removeMember(x.userId), `${x.name} was removed.`))}>
                            {x.you ? "Leave" : "Remove"}
                          </button>
                          <button className={p.textbtn} type="button" onClick={() => setConfirm(null)}>
                            Cancel
                          </button>
                        </span>
                      ) : (
                        (x.you ? !lastOwner : owner) && (
                          <button className={p.revoke} type="button" onClick={() => setConfirm(x.userId)} aria-label={x.you ? "Leave this workspace" : `Remove ${x.name}`}>
                            {x.you ? "Leave" : "Remove"}
                          </button>
                        )
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {show !== "name" && seats && me?.hosted && (
        <p className={m.seats}>
          {seats.billable} {seats.billable === 1 ? "seat" : "seats"}: owners and members count, viewers are free.
        </p>
      )}

      {show !== "name" && owner && invites.length > 0 && (
        <table className={m.table} aria-label="Pending invites">
          <thead>
            <tr>
              <th>Pending invite</th>
              <th className={m.hideS}>Role</th>
              <th className={m.hideS}>Expires</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {invites.map((i) => (
              <tr key={i.id} data-invite={i.email}>
                <td>
                  <b style={{ fontWeight: 500, color: "var(--text)" }}>{i.email}</b>
                  <div className={m.meta}>
                    {ROLE_LABEL[i.role]} · {i.state === "expired" ? "expired" : `expires ${day(i.expiresAt)}`}
                  </div>
                </td>
                <td className={m.hideS}>{ROLE_LABEL[i.role]}</td>
                <td className={m.hideS}>
                  <span className={`${m.state} ${i.state === "expired" ? m.expired : ""}`}>{i.state === "expired" ? "Expired" : day(i.expiresAt)}</span>
                </td>
                <td>
                  <div className={m.acts}>
                    <button className={p.textbtn} type="button" disabled={busy !== null} onClick={() => void run(`re:${i.id}`, () => resendInvite(i.id), `Sent a new link to ${i.email}.`)}>
                      {busy === `re:${i.id}` ? "Sending…" : "Resend"}
                    </button>
                    <button className={p.revoke} type="button" disabled={busy !== null} onClick={() => void run(`rv:${i.id}`, () => revokeInvite(i.id), `The invite to ${i.email} was withdrawn.`)} aria-label={`Revoke the invite to ${i.email}`}>
                      Revoke
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );

  async function leave() {
    if (busy) return;
    setBusy("leave");
    setError(null);
    try {
      await leaveWorkspace();
      window.location.assign("/now");
    } catch (e) {
      setBusy(null);
      setConfirm(null);
      setError(memberErrorText(e));
    }
  }
}
