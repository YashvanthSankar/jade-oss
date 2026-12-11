import path from "node:path";
import { defineConfig } from "vitest/config";

// Tests tagged `pg` (*.pg.test.ts) need real Postgres. They run only when
// TEST_PG=1 (set by scripts/test-pg.sh); the default run excludes them.
const pg = process.env.TEST_PG === "1";
const suffix = pg ? "pg.test.ts" : "test.ts";

const project = (name: string, root: string, dirs = ["src"], { setup, ...extra }: Record<string, unknown> & { setup?: string[] } = {}) => ({
  ...extra,
  test: {
    name,
    root,
    ...(setup ? { setupFiles: setup } : {}),
    include: dirs.flatMap((dir) => [`${dir}/**/*.${suffix}`, ...(pg ? [] : [`${dir}/**/*.test.tsx`])]),
    exclude: pg ? ["**/node_modules/**"] : ["**/node_modules/**", "**/*.pg.test.ts"],
  },
});

export default defineConfig({
  test: {
    projects: [
      project("core", "packages/core"),
      // The billing gate fails closed without a plan context (Task 27): the api tests start with "nothing enforced".
      project("api", "apps/api", ["src"], { setup: ["src/test-setup.ts"] }),
      // Components render to static HTML in Node (react-dom/server): no browser DOM needed.
      // jadectl (Task 35): the CLI, with a scripted fetch and a temp HOME.
      project("jadectl", "packages/jadectl", ["test"]),
      project("web", "apps/web", ["lib", "components"], { resolve: { alias: { "@": path.resolve(import.meta.dirname, "apps/web") } } }),
    ],
  },
});
