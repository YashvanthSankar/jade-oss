import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TrashData } from "@/lib/api";
import { TrashList } from "./TrashList";

// Task 28 review: what each role sees in the Trash. Viewers see everything, with no Restore and their own footer line.

const NOW = Date.parse("2026-12-10T12:00:00Z");
const noop = () => {};
const data = {
  days: 30,
  tasks: [{ id: "t1", ref: "HUB-1", title: "Rotate the staging certs", projectId: "p1", deletedAt: "2026-12-08T12:00:00Z" }],
  projects: [{ id: "p2", key: "LAB", name: "Lab notes", color: "#be185d", archivedAt: "2026-12-10T09:00:00Z", restoreGroupId: "g1" }],
  memory: [
    {
      id: "m1",
      kind: "rule",
      text: "Never push to main directly.",
      projectId: "p1",
      project: { id: "p1", key: "HUB", name: "Hub" },
      statusReason: null,
      archivedAt: "2026-12-09T12:00:00Z",
      restoreGroupId: "g2",
    },
  ],
} as unknown as TrashData;
const projects = { p1: { name: "Hub", color: "#0f766e" } };
const render = (canRestore: boolean, conflict: string | null = null) =>
  renderToStaticMarkup(
    <TrashList
      data={data}
      now={NOW}
      projects={projects}
      canRestore={canRestore}
      busy={null}
      conflict={conflict}
      onRestoreTask={noop}
      onRestoreProject={noop}
      onRestoreMemory={noop}
      onKeepArchived={noop}
    />,
  );

describe("the Trash, by role", () => {
  it("owners and members: every row has Restore, with days left and when", () => {
    const html = render(true);
    expect(html.match(/>Restore</g)).toHaveLength(3);
    for (const label of ["Restore HUB-1", "Restore Lab notes", "Restore memory entry"]) expect(html).toContain(`aria-label="${label}"`);
    expect(html).toContain("28 days left");
    expect(html).toContain("Deleted 2 days ago");
    expect(html).toContain("Archived yesterday");
    expect(html).toContain("Restore puts it back as it was before");
  });

  it("viewers: the same rows, read only, with their own line", () => {
    const html = render(false);
    expect(html).toContain("Rotate the staging certs");
    expect(html).toContain("Lab notes");
    expect(html).toContain("Never push to main directly.");
    expect(html).not.toMatch(/<button/);
    expect(html).not.toContain("Restore puts it back");
    expect(html).toContain("Viewers can look at the Trash. An owner or member can restore.");
    // A conflict prompt never shows to a viewer either.
    expect(render(false, "m1")).not.toContain("Restore anyway");
  });

  it("a memory entry changed since it was archived asks first", () => {
    const html = render(true, "m1");
    expect(html).toContain("Someone changed this entry since it was archived.");
    expect(html).toContain("Restore anyway");
    expect(html).toContain("Keep it archived");
  });

  it("empty", () => {
    const html = renderToStaticMarkup(
      <TrashList data={{ days: 30, tasks: [], projects: [], memory: [] }} now={NOW} projects={{}} canRestore busy={null} conflict={null} onRestoreTask={noop} onRestoreProject={noop} onRestoreMemory={noop} onKeepArchived={noop} />,
    );
    expect(html).toContain("The Trash is empty.");
  });
});
