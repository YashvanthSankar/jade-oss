/**
 * The public docs (Task 20): every page, in reading order, with the one-line description llms.txt and search use.
 * Content lives in content/docs/<slug>.md; the welcome page's slug is "index" and its address is /docs.
 * Every example in the content is fictional (Orbit/ORB, Lumen/LUM, Home/HOM, Sam, "Claude · orbit-app").
 */

export interface DocPage {
  slug: string;
  title: string;
  /** Shorter label for the sidebar, when the title is long. */
  nav?: string;
  description: string;
  section: string;
}

export const SECTIONS = ["Get started", "Use Jade", "Agents", "Build on Jade", "Run Jade", "Help"] as const;

export const DOCS: DocPage[] = [
  { slug: "index", title: "What is Jade", nav: "Welcome", section: "Get started", description: "Mission control for your coding agents: one queue across every repo, project memory, checkpoints and handoff, and one screen to supervise them." },
  { slug: "quickstart", title: "Quickstart", section: "Get started", description: "Create your workspace, add a project, and add your first tasks in plain words." },
  { slug: "accounts", title: "Accounts, workspaces and invites", nav: "Accounts and invites", section: "Get started", description: "Sign in with an email code, Google or a password; several workspaces and the switcher; roles; inviting and removing people." },
  { slug: "billing", title: "Plans and billing", section: "Get started", description: "Hosted Jade's plans: Free (one person, 3 projects, 2 agent keys), Pro and Team in INR through Razorpay, the founder price, seats, failed payments, what happens when a plan ends, exempt workspaces." },
  { slug: "quick-add", title: "Quick-add", section: "Use Jade", description: "The full quick-add grammar: project prefix, dates, #labels, priority words, @me and @agent." },
  { slug: "views", title: "Views and keyboard shortcuts", nav: "Views and shortcuts", section: "Use Jade", description: "Today, Upcoming, Inbox, projects and the Board; ⌘K and every keyboard shortcut." },
  { slug: "undo", title: "Undo, receipts and Trash", section: "Use Jade", description: "Change groups, receipts with Undo and Redo, conflicts (Keep current or Restore) and the 30-day Trash." },
  { slug: "ask-jade", title: "Ask Jade", section: "Use Jade", description: "The assistant on your own AI key: providers, Test connection, what it can do, Confirm and privacy." },
  { slug: "agents", title: "Connect your agents", section: "Agents", description: "npx jadectl connect (one approval per machine); agent keys, scopes and projects (create, edit, revoke); connect Claude Code, Cursor, Codex or any MCP client; the claim workflow." },
  { slug: "claude-code-plugin", title: "Claude Code plugin", section: "Agents", description: "Install the open-source plugin: every session starts with a ranked brief, progress and checkpoints are saved automatically, secrets are redacted and transcripts stay on your machine." },
  { slug: "agent-guide", title: "jadectl for agents", section: "Agents", description: "The jadectl commands agents run from a shell: next, progress, checkpoint, ask, done, release, status, live; --json, exit codes, and the work loop." },
  { slug: "agent-quickstart", title: "Agent quickstart", section: "Agents", description: "Written for AI agents: authenticate, find projects, next_task → claim → note → complete, conflicts, etiquette." },
  { slug: "memory", title: "Project memory", section: "Agents", description: "Rules, decisions, gotchas and where things are: what every agent reads before a task, how agents add to it, Needs review, Import and export." },
  { slug: "checkpoints", title: "Checkpoints and handoff", section: "Agents", description: "Checkpoints, the resume packet and Copy resume prompt; Claude Code hooks and AGENTS.md text so any tool picks up where the last one stopped." },
  { slug: "mission-control", title: "Mission control", section: "Agents", description: "See what every agent is doing, live: pause, answer questions, take back, hand off, undo a whole run; claim leases, loop flags and the 7-day stats." },
  { slug: "mcp", title: "MCP tool reference", section: "Agents", description: "Every MCP tool with its arguments, results and errors." },
  { slug: "api", title: "REST API", section: "Build on Jade", description: "Authentication, every endpoint with examples, error codes and rate limits. OpenAPI at /openapi.json." },
  { slug: "webhooks", title: "Webhooks", section: "Build on Jade", description: "Events, the payload, verifying Jade-Signature in Node and Python, retries and ordering." },
  { slug: "self-hosting", title: "Self-hosting", section: "Run Jade", description: "Deploy with one script: requirements, the setup code, upgrades, rollback, backups and restore, logs, domains." },
  { slug: "security", title: "Security", section: "Run Jade", description: "How keys and secrets are stored, SSRF protection, CSRF, rate limits and what is logged." },
  { slug: "faq", title: "FAQ and troubleshooting", nav: "FAQ", section: "Help", description: "Common questions, and fixes for agents, Ask Jade, webhooks and self-hosting." },
  { slug: "changelog", title: "Changelog", section: "Help", description: "What's new in Jade." },
];

export const docBySlug = (slug: string) => DOCS.find((d) => d.slug === slug);

/** The page's address: /docs for the welcome page, /docs/<slug> for the rest. */
export const docHref = (slug: string) => (slug === "index" ? "/docs" : `/docs/${slug}`);

/** The page as raw Markdown. */
export const docMarkdownHref = (slug: string) => `/docs/${slug}.md`;

export function neighbours(slug: string): { prev: DocPage | null; next: DocPage | null } {
  const i = DOCS.findIndex((d) => d.slug === slug);
  return { prev: i > 0 ? DOCS[i - 1]! : null, next: i >= 0 && i < DOCS.length - 1 ? DOCS[i + 1]! : null };
}
