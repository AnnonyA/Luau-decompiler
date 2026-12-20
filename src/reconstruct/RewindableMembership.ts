/** Membership-only reconstruction state. Nested probes can undo only the
 * changes they made, rather than copy an increasingly large visited set. */
export class RewindableMembership extends Set<number> {
  private readonly undo: Array<{ add: boolean; value: number }> = [];
  private depth = 0;

  checkpoint(): number {
    this.depth++;
    return this.undo.length;
  }

  rewind(at: number): void {
    while (this.undo.length > at) {
      const entry = this.undo.pop()!;
      if (entry.add) super.add(entry.value);
      else super.delete(entry.value);
    }
    this.depth--;
  }

  /** Accept the innermost changes while keeping them rewindable by an
   * enclosing probe. No checkpoint retains the log once the outermost
   * transaction commits. */
  commit(): void {
    if (this.depth === 0) throw new Error("no membership checkpoint");
    if (--this.depth === 0) this.undo.length = 0;
  }

  override add(value: number): this {
    if (this.depth && !this.has(value)) this.undo.push({ add: false, value });
    return super.add(value);
  }

  override delete(value: number): boolean {
    if (this.depth && this.has(value)) this.undo.push({ add: true, value });
    return super.delete(value);
  }

  override clear(): void {
    if (this.depth) for (const value of this) this.undo.push({ add: true, value });
    super.clear();
  }
}
