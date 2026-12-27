/** What memory refuses, and why. Its text is safe to show to the user and to the agent. */
export class MemoryError extends Error {
  readonly kind: "invalid" | "missing" | "conflict";

  constructor(kind: MemoryError["kind"], message: string) {
    super(message);
    this.kind = kind;
  }
}
