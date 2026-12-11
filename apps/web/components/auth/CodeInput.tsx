"use client";

import { useRef } from "react";
import styles from "@/app/(auth)/auth.module.css";

/**
 * Six boxes for a sign-in code (Task 26). Typing moves on; Backspace moves back; a paste (or the phone's one-time
 * code suggestion) of the whole code fills every box. `onComplete` fires once all six digits are in.
 */
export function CodeInput({
  value,
  onChange,
  onComplete,
  invalid,
  disabled,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  onComplete?: (v: string) => void;
  invalid?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const digits = Array.from({ length: 6 }, (_, i) => value[i] ?? "");

  const set = (next: string, focus: number) => {
    const clean = next.replace(/\D/g, "").slice(0, 6);
    onChange(clean);
    refs.current[Math.min(Math.max(focus, 0), 5)]?.focus();
    if (clean.length === 6) onComplete?.(clean);
  };

  return (
    <div className={styles.code} role="group" aria-label="Sign-in code">
      {digits.map((d, i) => (
        <span key={i} style={{ display: "contents" }}>
          {i === 3 && <span className={styles.gap} aria-hidden="true" />}
          <input
            ref={(el) => {
              refs.current[i] = el;
            }}
            aria-label={`Digit ${i + 1} of 6`}
            aria-invalid={invalid || undefined}
            inputMode="numeric"
            autoComplete={i === 0 ? "one-time-code" : "off"}
            pattern="[0-9]*"
            maxLength={i === 0 ? 6 : 1}
            autoFocus={autoFocus && i === 0}
            disabled={disabled}
            value={d}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              const typed = e.currentTarget.value.replace(/\D/g, "");
              if (!typed) return set(value.slice(0, i) + value.slice(i + 1), i);
              // Several digits at once (autofill into the first box): spread them from here.
              const next = (value.slice(0, i) + typed + value.slice(i + typed.length)).slice(0, 6);
              set(next, i + typed.length);
            }}
            onKeyDown={(e) => {
              if (e.key === "Backspace" && !digits[i] && i > 0) {
                e.preventDefault();
                set(value.slice(0, i - 1) + value.slice(i), i - 1);
              } else if (e.key === "ArrowLeft" && i > 0) refs.current[i - 1]?.focus();
              else if (e.key === "ArrowRight" && i < 5) refs.current[i + 1]?.focus();
            }}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData("text").replace(/\D/g, "");
              if (!pasted) return;
              e.preventDefault();
              set(pasted.slice(0, 6), pasted.length);
            }}
          />
        </span>
      ))}
    </div>
  );
}
