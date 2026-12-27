import { chmodSync } from "node:fs";

let warned = false;

/** Closes files or folders to other accounts on this computer. Not every drive or owner allows that, so a refusal warns once and stops nothing. */
export function ownerOnly(paths: string[], mode: 0o600 | 0o700) {
  try {
    for (const path of paths) chmodSync(path, mode);
  } catch {
    if (!warned) console.warn("Relay could not close its data to other accounts on this computer. It runs with the access rights as they are.");
    warned = true;
  }
}
