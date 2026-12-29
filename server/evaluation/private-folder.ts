import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

/** Whether a folder is a checkout or lies in one, where its files can end up in a commit. */
export const inCheckout = (folder: string): boolean =>
  existsSync(join(folder, ".git")) || (dirname(folder) !== folder && inCheckout(dirname(folder)));

/**
 * Why a folder is no place for private data, or null when it is one. A checkout
 * is none, also when a link leads into it, because its files can end up in a
 * commit. Neither is a folder that other accounts can open. Throws when it
 * cannot look. `name` is what the reason calls the folder.
 */
export function unsafeFolder(folder: string, name: string): string | null {
  const real = realpathSync(folder);
  if (inCheckout(real)) return `${name} lies in a Git checkout.`;
  if (statSync(real).mode & 0o077) return `Other accounts on this computer can open ${name}.`;
  return null;
}

/** Why the database is no place for private test cases, or null when it is one. */
export function unsafePlace(db: DatabaseSync): string | null {
  const file = db.location(), name = "Relay's data folder";
  if (!file) return "Relay keeps no data on disk.";
  try {
    // The file itself can be a link.
    return unsafeFolder(dirname(file), name) ?? unsafeFolder(dirname(realpathSync(file)), name);
  } catch {
    return `${name} could not be checked.`;
  }
}
