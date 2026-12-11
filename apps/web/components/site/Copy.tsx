"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/Icon";

/** Copies `text`; true for 1.6 s after a copy. The text stays visible on the page if the clipboard is refused. */
function useCopy(text: string): [boolean, () => void] {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return [
    done,
    () => {
      void navigator.clipboard?.writeText(text).catch(() => {});
      setDone(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setDone(false), 1600);
    },
  ];
}

/** The hero's command chip: "$ claude mcp add jade …" with Copy. */
export function CommandChip({ command }: { command: string }) {
  const [done, copy] = useCopy(command);
  return (
    <button className={`cmd${done ? " done" : ""}`} type="button" onClick={copy} aria-label="Copy the install command" data-copy={command}>
      <span className="cmd__p">$</span>
      <span className="cmd__t">claude mcp add jade …</span>
      <span className="cmd__c" aria-live="polite">
        <Icon name={done ? "check" : "copy"} size={14} />
        {done ? "Copied" : "Copy"}
      </span>
    </button>
  );
}

/** A code card's Copy button. */
export function CodeCopy({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, copy] = useCopy(text);
  return (
    <button className={`code__copy${done ? " done" : ""}`} type="button" onClick={copy} data-copy={text}>
      <Icon name={done ? "check" : "copy"} size={14} />
      <span aria-live="polite">{done ? "Copied" : label}</span>
    </button>
  );
}
