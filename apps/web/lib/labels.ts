import type { Status } from "@jade/core";

export const PRIORITY_LABEL = ["No priority", "Low", "Medium", "High", "Urgent"] as const;

export const STATUS_LABEL: Record<Status, string> = {
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  blocked: "Blocked",
  done: "Done",
  cancelled: "Cancelled",
};
