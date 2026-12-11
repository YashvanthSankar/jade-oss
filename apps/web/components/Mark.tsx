/** The Jade mark: a status circle with a gap, and a tick breaking out of it. */
export function Mark({ size = 20, title }: { size?: number; title?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 22 22"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      <path d="M16.06 7.5A7 7 0 1 1 11.81 4.24" />
      <path d="M6.8 11.2l3 3L19 4.2" />
    </svg>
  );
}
