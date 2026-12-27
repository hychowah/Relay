import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

/** Whether a folder is a checkout or lies in one, where its files can end up in a commit. */
export const inCheckout = (folder: string): boolean =>
  existsSync(join(folder, ".git")) || (dirname(folder) !== folder && inCheckout(dirname(folder)));

/**
 * Why the database is no place for private test cases, or null when it is one.
 * A checkout is none, also when a link leads into it, because its files can
 * end up in a commit. Neither is a folder that other accounts can open.
 */
export function unsafePlace(db: DatabaseSync): string | null {
  const file = db.location();
  if (!file) return "Relay keeps no data on disk.";
  try {
    for (const folder of [realpathSync(dirname(file)), dirname(realpathSync(file))]) {
      if (inCheckout(folder)) return "Relay's data folder lies in a Git checkout.";
      if (statSync(folder).mode & 0o077) return "Other accounts on this computer can open Relay's data folder.";
    }
  } catch {
    return "Relay's data folder could not be checked.";
  }
  return null;
}
