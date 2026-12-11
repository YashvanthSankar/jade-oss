"use client";

import { CopyIcon, TickIcon } from "@/components/Icons";
import s from "./docs.module.css";
import { useCopy } from "./useCopy";

/** Copy the page as Markdown, or open it as Markdown (for agents, and for pasting into one). */
export function PageActions({ markdown, mdHref }: { markdown: string; mdHref: string }) {
  const { copied, copy } = useCopy();
  return (
    <div className={s.actions}>
      <button type="button" className={s.action} onClick={() => void copy(markdown)} aria-label={copied ? "Page copied as Markdown" : "Copy this page as Markdown"}>
        {copied ? <TickIcon size={12} /> : <CopyIcon size={13} />}
        <span aria-hidden="true">{copied ? "Copied" : "Copy page"}</span>
      </button>
      <a className={s.action} href={mdHref} data-testid="view-markdown">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <rect x="3" y="5.5" width="18" height="13" rx="2" />
          <path d="M6.5 15V9l2.5 3 2.5-3v6M15.5 9v6m0 0-2-2m2 2 2-2" />
        </svg>
        <span>Markdown</span>
      </a>
    </div>
  );
}
