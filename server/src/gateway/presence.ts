// Who has STeP open right now, for the administrator's page. Kept in memory only: any signed-in request (the web
// app asks /api/presence every minute while it is open) marks the person, and a restart simply starts empty.
/** A person counts as online for this long after their last request. */
export const ONLINE_WINDOW_MS = 3 * 60_000;

export type OnlinePerson = { userId: string; email: string; at: number };

export class Presence {
  private readonly last = new Map<string, OnlinePerson>();

  constructor(
    private readonly now: () => number = Date.now,
    readonly windowMs = ONLINE_WINDOW_MS,
  ) {}

  touch(who: { userId: string; email: string }): void {
    this.last.set(who.userId, { userId: who.userId, email: who.email, at: this.now() });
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
