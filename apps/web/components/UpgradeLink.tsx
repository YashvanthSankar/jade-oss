/** "Upgrade", next to Free's limit in plain words (Task 27): Settings → Billing. */
export function UpgradeLink({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <>
      {" "}
      <a href="/settings/billing" style={{ color: "inherit", fontWeight: 500, textDecoration: "underline", textUnderlineOffset: 3 }}>
        Upgrade
      </a>
    </>
  );
}
