/** The guides (Task 36). Kept apart from pages.ts so the docs' llms.txt can list them without the metadata helpers. */

/** The guides (Task 36): each answers one question people ask search engines and AI assistants. */
export interface Guide {
  slug: string;
  /** The page's h1 and the start of its title. */
  title: string;
  /** The question it answers, in the words people use. */
  question: string;
  description: string;
}

export const GUIDES: Guide[] = [
  {
    slug: "run-multiple-claude-code-agents",
    title: "Run several Claude Code agents without collisions",
    question: "How do I run several Claude Code agents across repos without two of them editing the same thing?",
    description: "Two agents on one task waste a session and leave conflicting edits. How claims with leases give each task one agent at a time, across every repo.",
  },
  {
    slug: "agent-memory-across-sessions",
    title: "Keep agent memory across sessions and tools",
    question: "How do I stop my coding agent forgetting what we decided last session?",
    description: "Coding agents forget decisions and gotchas when a session ends. How a per-project memory, approved by people, reaches every agent in every tool.",
  },
  {
    slug: "resume-agent-work-after-session-limit",
    title: "Resume agent work after a session limit",
    question: "My agent's session ran out mid-task. How does the next session pick up where it stopped?",
    description: "When a session hits its limit or compacts, the next agent starts cold. How checkpoints and a resume packet let any agent in any tool carry on.",
  },
  {
    slug: "supervise-coding-agents",
    title: "How to supervise coding agents",
    question: "How do I watch several coding agents at once, and when should I step in?",
    description: "What to watch when several coding agents work at once, and when to step in: questions, pauses, quiet agents, loops, take back, hand off and undo.",
  },
];

export const guideHref = (slug: string) => `/guides/${slug}`;
export const guideBySlug = (slug: string) => GUIDES.find((g) => g.slug === slug);
