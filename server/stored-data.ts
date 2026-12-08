import type { Hono } from "hono";
import type { Store, StoredItem } from "./store.ts";

const day = 24 * 60 * 60 * 1000;

/**
 * One kind of data the server keeps as the user works, such as browsing
 * history. The module that owns the data describes it; the Stored data screen
 * lists every category with its size, clears it and forgets the items past the
 * user's limits.
 */
export interface StoredCategory {
  id: string;
  name: string;
  description: string;
  /** Days an item is kept until the user chooses; null keeps it for ever. */
  defaultDays: number | null;
  /** Whether the user may also keep only the newest items; off until chosen. */
  countLimit?: boolean;
  /**
   * The items the user's limits and Clear may delete, with the time each one's
   * age counts from and its size. A category leaves out what must be kept.
   */
  items(): StoredItem[];
  /** Forgets these items; one it cannot forget now stays for a later clean. */
  forget(ids: string[]): void;
}

interface Limits {
  days: number | null;
  keep: number | null;
}

/**
 * Adds the stored data routes; returns the clean-up to run now and then.
 * A category's limits are `autoCleanDays` and, only on a category with
 * `countLimit`, `autoCleanKeep`; the client shows a count line only when that
 * key is there. Null turns a limit off.
 */
export function addStoredData(app: Hono, store: Store, categories: StoredCategory[], now = Date.now) {
  const limits = (category: StoredCategory): Limits =>
    store.cleanup(category.id) ?? { days: category.defaultDays, keep: null };
  /** The items older than the days, or past the newest [keep]. */
  const past = (items: StoredItem[], { days, keep }: Limits) => {
    const newest = [...items].sort((a, b) => b.at - a.at);
    const before = days === null ? -Infinity : now() - days * day;
    return newest.filter((item, index) => item.at < before || (keep !== null && index >= keep));
  };
  const clean = () => {
    for (const category of categories) {
      const gone = past(category.items(), limits(category));
      if (gone.length) category.forget(gone.map((item) => item.id));
    }
  };
  const find = (id: string) => categories.find((item) => item.id === id);
  const unknown = { error: "Unknown stored data." };
  const limit = (value: unknown, most: number) =>
    value === null || (Number.isInteger(value) && (value as number) >= 1 && (value as number) <= most);

  app.get("/api/stored-data", (c) => c.json(categories.map((category) => {
    const items = category.items(), { days, keep } = limits(category);
    return {
      id: category.id, name: category.name, description: category.description,
      items: items.length, bytes: items.reduce((sum, item) => sum + item.bytes, 0),
      autoCleanDays: days, ...category.countLimit ? { autoCleanKeep: keep } : {},
    };
  })));
  app.put("/api/stored-data/:id", async (c) => {
    const category = find(c.req.param("id"));
    if (!category) return c.json(unknown, 404);
    const body = await c.req.json() as { autoCleanDays?: unknown; autoCleanKeep?: unknown; deleteOlder?: unknown };
    // A limit the body leaves out keeps its saved value.
    const chosen = { ...limits(category) };
    if ("autoCleanDays" in body) {
      if (!limit(body.autoCleanDays, 3650)) return c.json({ error: "Choose 1 to 3650 days, or turn auto-clean off." }, 400);
      chosen.days = body.autoCleanDays as number | null;
    }
    if ("autoCleanKeep" in body) {
      if (!category.countLimit || !limit(body.autoCleanKeep, 9999))
        return c.json({ error: "Choose to keep 1 to 9999 items, or turn the count limit off." }, 400);
      chosen.keep = body.autoCleanKeep as number | null;
    }
    // Limits that would delete more items now than the saved ones are saved
    // only once the user has seen how many and agreed: nothing is lost to a
    // slip of the hand, and turning one limit off is never held up by
    // items the other limit deletes anyway at its next clean.
    const items = category.items(), going = new Set(past(items, limits(category)).map((item) => item.id));
    const older = past(items, chosen).filter((item) => !going.has(item.id)).length;
    if (older > 0 && body.deleteOlder !== true) return c.json({ saved: false, older });
    store.setCleanup(category.id, chosen.days, chosen.keep);
    clean();
    return c.json({ saved: true, older });
  });
  app.delete("/api/stored-data/:id", (c) => {
    const category = find(c.req.param("id"));
    if (!category) return c.json(unknown, 404);
    category.forget(category.items().map((item) => item.id));
    return c.body(null, 204);
  });
  return clean;
}
