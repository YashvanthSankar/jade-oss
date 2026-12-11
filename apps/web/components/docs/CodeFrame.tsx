"use client";

import type { ReactNode } from "react";
import { CopyIcon, TickIcon } from "@/components/Icons";
import s from "./docs.module.css";
import { useCopy } from "./useCopy";

/** A code block's frame: its language, and a Copy button that copies the code exactly as written. */
export function CodeFrame({ code, label, children }: { code: string; label: string; children: ReactNode }) {
  const { copied, copy } = useCopy();
  return (
    <div className={`${s.code} ${label ? "" : s.bare}`} data-code-block>
      <div className={s.codeHead}>
        {label && <span className={s.codeLang}>{label}</span>}
        <button type="button" className={s.copy} onClick={() => void copy(code)} aria-label={copied ? "Copied" : "Copy code"}>
          {copied ? <TickIcon size={12} /> : <CopyIcon size={13} />}
          <span aria-hidden="true">{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      {children}
    </div>
  );
}
