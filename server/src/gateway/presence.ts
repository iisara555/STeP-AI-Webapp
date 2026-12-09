// Who has STeP open right now. Kept in memory only: any signed-in request (the web
// app asks /api/presence every minute while it is open) marks the person, and a restart simply starts empty.
/** A person counts as online for this long after their last request. */
export const ONLINE_WINDOW_MS = 3 * 60_000;

export type OnlinePerson = { userId: string; email: string; name?: string; at: number };

export class Presence {
  private readonly last = new Map<string, OnlinePerson>();

  constructor(
    private readonly now: () => number = Date.now,
    readonly windowMs = ONLINE_WINDOW_MS,
  ) {}

  touch(who: { userId: string; email: string; name?: string }): void {
    const name = who.name || this.last.get(who.userId)?.name;
    this.last.set(who.userId, { userId: who.userId, email: who.email, name, at: this.now() });
  }

  forget(userId: string): void {
    this.last.delete(userId);
  }

  /** Everyone seen within the window; older entries are dropped. */
  online(): OnlinePerson[] {
    const since = this.now() - this.windowMs;
    const people: OnlinePerson[] = [];
    for (const [id, person] of this.last) {
      if (person.at < since) this.last.delete(id);
      else people.push(person);
    }
    return people;
  }
}
