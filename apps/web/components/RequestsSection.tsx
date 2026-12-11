"use client";

import { useEffect, useState } from "react";
import { ApiError, deleteAccessRequest, listAccessRequests, type AccessRequest, type Role } from "@/lib/api";
import p from "@/components/pages.module.css";

const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/** Settings → Requests (Ruling 48): who asked for access on the landing page. Owner only; others see nothing. */
function RequestsSection() {
  const [rows, setRows] = useState<AccessRequest[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The list belongs to whoever runs the server (Task 26): on a hosted server other workspace owners get 403.
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    let live = true;
    listAccessRequests()
      .then((r) => live && setRows(r.requests))
      .catch((e) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 403) setHidden(true);
        else setError("Couldn’t load requests. Try again.");
      });
    return () => {
      live = false;
    };
  }, []);

  async function remove(id: string) {
    setError(null);
    try {
      await deleteAccessRequest(id);
      setRows((r) => (r ?? []).filter((x) => x.id !== id));
    } catch {
      setError("Couldn’t delete that request. Try again.");
    }
  }

  if (hidden) return null;
  return (
    <section className={p.section} aria-labelledby="requests-h">
      <h2 className={p.group} id="requests-h">
        Requests
      </h2>
      <div className={p.row} style={{ borderBottom: 0, paddingBottom: 0 }}>
        <div>
          <div className={p.label}>People who asked for access</div>
          <div className={p.desc}>From Request access on the public page. Only you can see these.</div>
        </div>
        <div className={p.ctrl} />
      </div>
      {error && (
        <p className={p.err} role="alert">
          {error}
        </p>
      )}
      {rows === null ? null : rows.length === 0 ? (
        <p className={p.help} style={{ padding: "12px 0" }}>
          No requests yet.
        </p>
      ) : (
        <table className={p.table} aria-label="Access requests">
          <thead>
            <tr>
              <th>Email</th>
              <th>Note</th>
              <th>Asked</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className={p.name}>{r.email}</td>
                <td>{r.note ?? "—"}</td>
                <td style={{ whiteSpace: "nowrap" }}>{when(r.createdAt)}</td>
                <td>
                  <button type="button" className={p.revoke} onClick={() => remove(r.id)} aria-label={`Delete the request from ${r.email}`}>
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function OwnerRequests({ role }: { role: Role | null }) {
  return role === "owner" ? <RequestsSection /> : null;
}
