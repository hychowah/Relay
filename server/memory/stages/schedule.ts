import type { Schedule } from "./contracts.ts";

export const schedule: Schedule = {
  checkTime: 30_000,

  /**
   * Skipped once the agent has called memory_save or memory_forget, because
   * what it saved, forgot or was refused must not come back under another key.
   * A save that was only misquoted does not count: the user's decision still
   * stands. `again` checks whatever the agent changed.
   */
  skipsCheck: ({ again, calls }) => !again &&
    calls.some(({ tool, misquoted }) => ["memory_save", "memory_forget"].includes(tool) && !misquoted),
};
