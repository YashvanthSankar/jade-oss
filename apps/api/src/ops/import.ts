import { type Actor, buildImport, type ImportPlan, type MemoryKind, type RepoImport, reviewAfterFor } from "@jade/core";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { memoryEntries, pageBlocks, projectImports } from "../db/schema.js";
import { actorView } from "../webhooks/outbox.js";
import { lockForWrite } from "./engine.js";
import { type Author, blockJson, changeBlock, insertBlock, logPage, type PageBlock, pageTarget } from "./notebook.js";
import { type MemoryEntry, memoryJson } from "./serialize.js";

/**
 * The cold-start import (Notebook): a repo's facts, gathered by the client (jadectl import), become the project's
 * Overview and Architecture blocks, imported memory facts and the CLAUDE.md dedupe list, so the first brief is useful.
 * Idempotent: a re-import updates the import's own blocks (versioned, like any edit) and its facts (by key) in place,
 * archives facts the repo no longer has, and never brings back one a person archived. Imported facts wait for review
 * (like any agent proposal) but briefs include them, marked as imported. Needs write rights on the project.
 */

/** Why an imported fact was archived by a re-import (so a person's own archive is told apart and respected). */
export const GONE_REASON = "No longer in the repo (re-import).";

export interface ImportResult {
  dryRun: boolean;
  project: { id: string; key: string; name: string };
  overview: PageBlock | { text: string } | null;
  architecture: PageBlock | { text: string } | null;
  memory: { created: MemoryEntry[]; updated: MemoryEntry[]; unchanged: number; archived: number; keptArchived: number; keptApproved?: number; proposed?: ImportPlan["facts"] };
  claudeMd: number;
  skipped: ImportPlan["skipped"];
  counts: Record<string, number>;
}

export async function importRepo(db: Db, actor: Actor, projectKey: string, input: RepoImport, now: Date): Promise<ImportResult> {
  const plan = buildImport(input);
  if (input.dryRun) {
    const target = await pageTarget(db, actor, { project: projectKey }, "write");
    return {
      dryRun: true,
      project: { id: target.project.id, key: target.project.key, name: target.project.name },
      overview: plan.overview ? { text: plan.overview } : null,
      architecture: plan.architecture ? { text: plan.architecture } : null,
      memory: { created: [], updated: [], unchanged: 0, archived: 0, keptArchived: 0, proposed: plan.facts },
      claudeMd: plan.claudeMd.length,
      skipped: plan.skipped,
      counts: plan.counts,
    };
  }
  return db.transaction(async (tx) => {
    await lockForWrite(tx, actor);
    const target = await pageTarget(tx, actor, { project: projectKey }, "write");
    const project = target.project;
    const who = (await actorView(tx, actor)) as Author;

    /* the page: the import's own Overview and Architecture blocks, updated in place */
    const block = async (section: "overview" | "architecture", text: string | null): Promise<PageBlock | null> => {
      if (!text) return null;
      const rows = await tx
        .select()
        .from(pageBlocks)
        .where(and(eq(pageBlocks.projectId, project.id), isNull(pageBlocks.taskId), eq(pageBlocks.section, section), isNull(pageBlocks.deletedAt)));
      const mine = rows.find((r) => (r.body as { source?: string }).source === "import");
      if (mine) return mine.body.text === text ? blockJson(mine) : changeBlock(tx, actor, mine, { body: { text, source: "import" } }, "update", { now });
      return insertBlock(tx, actor, target, who, null, { section, kind: "text", body: { text, source: "import" }, position: 0 }, { now });
    };
    const overview = await block("overview", plan.overview);
    const architecture = await block("architecture", plan.architecture);

    /* memory: one entry per fact key */
    const existing = await tx.select().from(memoryEntries).where(and(eq(memoryEntries.projectId, project.id), isNotNull(memoryEntries.importKey)));
    const byKey = new Map(existing.map((r) => [r.importKey!, r]));
    const created: MemoryEntry[] = [];
    const updated: MemoryEntry[] = [];
    let unchanged = 0;
    let keptArchived = 0;
    let keptApproved = 0;
    for (const f of plan.facts) {
      const cur = byKey.get(f.key);
      if (!cur) {
        const [row] = await tx
          .insert(memoryEntries)
          .values({
            workspaceId: actor.workspaceId,
            projectId: project.id,
            kind: f.kind,
            text: f.text,
            status: "needs_review",
            sourceType: actor.type,
            sourceUserId: actor.type === "agent" ? null : actor.userId,
            sourceAgentKeyId: actor.type === "agent" ? actor.keyId : null,
            sourceName: who.name,
            evidence: {},
            paths: f.paths,
            origin: "import",
            importKey: f.key,
            reviewAfter: reviewAfterFor(f.kind as MemoryKind, now),
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        created.push(memoryJson(row!));
        continue;
      }
      // A person archived it (or replaced it): their call stands.
      if ((cur.status === "archived" && cur.statusReason !== GONE_REASON) || cur.status === "superseded") {
        keptArchived++;
        continue;
      }
      // A person approved it: an import never changes an approved entry (they edit it themselves).
      if (cur.status === "active") {
        keptApproved++;
        continue;
      }
      const same = cur.text === f.text && cur.kind === f.kind && JSON.stringify(cur.paths ?? []) === JSON.stringify(f.paths);
      if (same && cur.status !== "archived") {
        unchanged++;
        continue;
      }
      // Changed (or back in the repo): the new words wait for review again.
      const [row] = await tx
        .update(memoryEntries)
        .set({ text: f.text, kind: f.kind, paths: f.paths, status: "needs_review", statusReason: null, updatedAt: now, reviewAfter: reviewAfterFor(f.kind as MemoryKind, now) })
        .where(eq(memoryEntries.id, cur.id))
        .returning();
      updated.push(memoryJson(row!));
    }
    const keys = new Set(plan.facts.map((f) => f.key));
    let archived = 0;
    for (const r of existing) {
      // Only the import's own unreviewed facts are archived; an approved one stays.
      if (keys.has(r.importKey!) || r.status !== "needs_review") continue;
      await tx.update(memoryEntries).set({ status: "archived", statusReason: GONE_REASON, updatedAt: now }).where(eq(memoryEntries.id, r.id));
      archived++;
    }

    /* the dedupe list and the record of this import */
    const counts = { ...plan.counts, created: created.length, updated: updated.length, archived };
    // The dedupe list is kept only from a person's import: an agent key could otherwise hide any memory from every
    // brief by claiming the repo already says it. (A client's own claudeMd still applies to its own brief.)
    const storedClaudeMd = actor.type === "agent" ? [] : plan.claudeMd;
    await tx
      .insert(projectImports)
      .values({ projectId: project.id, workspaceId: actor.workspaceId, repo: input.repo?.slice(0, 100) ?? null, claudeMd: storedClaudeMd, counts, importedByType: who.type, importedByName: who.name, importedAt: now })
      .onConflictDoUpdate({ target: projectImports.projectId, set: { repo: input.repo?.slice(0, 100) ?? null, ...(actor.type === "agent" ? {} : { claudeMd: storedClaudeMd }), counts, importedByType: who.type, importedByName: who.name, importedAt: now } });
    await logPage(tx, actor, { id: project.id, kind: "import", projectId: project.id, taskId: null }, "update");
    return {
      dryRun: false,
      project: { id: project.id, key: project.key, name: project.name },
      overview,
      architecture,
      memory: { created, updated, unchanged, archived, keptArchived, keptApproved },
      claudeMd: storedClaudeMd.length,
      skipped: plan.skipped,
      counts: plan.counts,
    };
  });
}

/** The CLAUDE.md line hashes a person's import stored for the project (briefs skip these lines). */
export async function importedClaudeMd(db: Db, projectId: string): Promise<string[]> {
  // Only a person's import ever writes this list (an agent key's import leaves it as it was).
  const [r] = await db.select({ h: projectImports.claudeMd }).from(projectImports).where(eq(projectImports.projectId, projectId));
  return r?.h ?? [];
}
