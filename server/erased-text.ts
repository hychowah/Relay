import type { DatabaseSync } from "node:sqlite";

/**
 * Clears the database file of deleted text. `secure_delete` alone is not
 * enough: the write-ahead log still holds the deleted rows, and SQLite leaves
 * copies of moved rows in the free part of a page.
 */
export class ErasedText {
  private db: DatabaseSync;
  /** Whether a transaction deleted something since the last clearing. */
  private due = false;

  /** This is a start of Relay: it clears what a stop, or a failure, left. */
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec("CREATE TABLE IF NOT EXISTS erased_text (only INTEGER PRIMARY KEY CHECK (only = 1))");
    if (this.noted()) this.clear();
  }

  private noted = () => this.db.prepare("SELECT 1 FROM erased_text").get() !== undefined;

  /** This transaction erases text that may be nowhere in the file after it. The note is part of the transaction, so a stop before the clearing does not lose it. */
  note() {
    this.db.exec("INSERT OR IGNORE INTO erased_text VALUES (1)");
    this.due = true;
  }

  /** This transaction deletes rows, for which it is enough to empty the log. */
  noteLog() {
    this.due = true;
  }

  /** After each outermost transaction. Where text was erased it holds up Relay for about a second per 150 MB. */
  committed() {
    if (this.due) this.clear();
  }

  private clear() {
    // One try: what fails now would fail after every transaction.
    this.due = false;
    let cleared = true;
    try { if (this.noted()) this.db.exec("VACUUM"); }
    catch { cleared = false; }
    // Also without the VACUUM: most of the deleted text goes with this alone. It fails by its answer while another program reads.
    try { if (this.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()!.busy) cleared = false; }
    catch { cleared = false; }
    try { if (cleared) this.db.exec("DELETE FROM erased_text"); }
    catch { cleared = false; }
    // What was deleted is in no table by now, so the deletion itself stands.
    if (!cleared) console.warn("Deleted text may still be in the database file. The next forget, deleted chat or start of Relay clears it.");
  }
}
