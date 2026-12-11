"use client";

import { useEffect, useState } from "react";
import { projectColor } from "@/lib/derive";
import { useJade } from "@/lib/store";
import { Icon } from "./Icon";
import { MenuButton, MenuItem, MenuSep } from "./Menu";
import u from "./ui.module.css";

const KEY = "jade-project-filter";
const EVENT = "jade:project-filter";

/**
 * The project filter Now, the Inbox and Agents share (mockups: "works on Now, Inbox and Agents"): all projects, or one.
 * Remembered for this tab, and the same on every screen that has it.
 */
export function useProjectFilter(): [string | null, (id: string | null) => void] {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    const read = () => {
      try {
        setId(sessionStorage.getItem(KEY));
      } catch {
        // private mode: no memory, no harm
      }
    };
    read();
    window.addEventListener(EVENT, read);
    return () => window.removeEventListener(EVENT, read);
  }, []);
  return [
    id,
    (next) => {
      setId(next);
      try {
        if (next) sessionStorage.setItem(KEY, next);
        else sessionStorage.removeItem(KEY);
        window.dispatchEvent(new Event(EVENT));
      } catch {
        // ignore
      }
    },
  ];
}

export function ProjectFilter({ value, onChange, className }: { value: string | null; onChange: (id: string | null) => void; className?: string }) {
  const projects = useJade((s) => s.projects);
  const current = value ? projects[value] : null;
  return (
    <span className={className}>
      <MenuButton
        label="Filter by project"
        className={`${u.chip} ${current ? u.chipOn : ""}`}
        trigger={
          <>
            {current ? (
              <>
                <span className="dot" style={{ background: projectColor(current.color) }} />
                {current.name}
              </>
            ) : (
              "All projects"
            )}
            <Icon name="down" size={14} />
          </>
        }
      >
        {(close) => (
          <>
            <MenuItem close={close} onSelect={() => onChange(null)} right={current ? undefined : <Icon name="check" size={14} />}>
              All projects
            </MenuItem>
            <MenuSep />
            {Object.values(projects)
              .filter((p) => !p.archivedAt)
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((p) => (
                <MenuItem
                  key={p.id}
                  close={close}
                  onSelect={() => onChange(p.id)}
                  icon={<span className="dot" style={{ background: projectColor(p.color), margin: "0 4px" }} />}
                  right={value === p.id ? <Icon name="check" size={14} /> : undefined}
                >
                  {p.name}
                </MenuItem>
              ))}
          </>
        )}
      </MenuButton>
    </span>
  );
}
