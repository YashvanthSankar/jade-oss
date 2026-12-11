"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** Copies text and says so for a moment ("Copied"). */
export function useCopy(ms = 1600) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), ms);
      } catch {
        setCopied(false);
      }
    },
    [ms],
  );
  return { copied, copy };
}
