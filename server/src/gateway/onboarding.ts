// What a person has already been shown on first use ("ทัวร์แนะนำ"), kept with their account so the tour shows once
// per person on any browser or phone, not once per browser. One small file per person (<dataRoot>/users/<id>/).
import { z } from 'zod';
import { UserJsonFile } from './user-json.ts';

const Stored = z.object({
  /** The newest tour version the person finished or skipped, and when. */
  tour: z.object({ version: z.number().int().min(1), at: z.string() }).optional(),
  /** The newest first-time setup wizard version the person completed or skipped, and when. */
  setup: z.object({ version: z.number().int().min(1), at: z.string() }).optional(),
  /** The staff announcement the person closed, and when. Only the newest one is kept. */
  announcement: z.object({ id: z.string(), at: z.string() }).optional(),
  /** The newest "มีอะไรใหม่" note the person opened, and when (web/src/whats-new.ts numbers them). */
  whatsNew: z.object({ version: z.number().int().min(1), at: z.string() }).optional(),
});
type Stored = z.infer<typeof Stored>;

/** Body of PUT /api/onboarding: the tour version the person has now seen. */
export const SeenTour = z.object({ tour: z.number().int().min(1).max(1000) }).strict();
/** Body of POST /api/announcement/dismiss: the announcement the person closed. */
export const DismissAnnouncement = z.object({ id: z.string().regex(/^[a-f0-9]{32}$/) }).strict();
/** Body of PUT /api/onboarding/setup: the setup wizard version the person has finished or skipped. */
export const SeenSetup = z.object({ setup: z.number().int().min(1).max(1000) }).strict();

/** Body of PUT /api/onboarding/whats-new: the newest "มีอะไรใหม่" note the person has now seen. */
export const SeenWhatsNew = z.object({ whatsNew: z.number().int().min(1).max(100_000) }).strict();

export type OnboardingState = { tour: number };
export type WhatsNewState = { whatsNew: number };
export type SetupState = { setup: number };

export class OnboardingStore {
  private readonly file: UserJsonFile<Stored>;

  constructor(
    dataRoot: string,
    private readonly now: () => number = Date.now,
  ) {
    this.file = new UserJsonFile(
      dataRoot,
      'onboarding.json',
      (raw) => Stored.catch({}).parse(raw),
      () => ({}),
    );
  }

  /** 0 means the person has never seen a tour. */
  async state(userId: string): Promise<OnboardingState> {
    return { tour: (await this.file.read(userId)).tour?.version ?? 0 };
  }

  /** Records that the person saw this tour version; an older version never replaces a newer one. */
  async seeTour(userId: string, version: number): Promise<OnboardingState> {
    await this.file.change(userId, (stored) => {
      if ((stored.tour?.version ?? 0) < version)
        stored.tour = { version, at: new Date(this.now()).toISOString() };
    });
    return this.state(userId);
  }

  /** 0 means the person has not completed the first-time setup wizard yet. */
  async setupState(userId: string): Promise<SetupState> {
    return { setup: (await this.file.read(userId)).setup?.version ?? 0 };
  }

  /** Records that the person completed or skipped this setup wizard version; monotonic. */
  async seeSetup(userId: string, version: number): Promise<SetupState> {
    await this.file.change(userId, (stored) => {
      if ((stored.setup?.version ?? 0) < version)
        stored.setup = { version, at: new Date(this.now()).toISOString() };
    });
    return this.setupState(userId);
  }

  /** 0 means the person has never opened "มีอะไรใหม่". */
  async whatsNewState(userId: string): Promise<WhatsNewState> {
    return { whatsNew: (await this.file.read(userId)).whatsNew?.version ?? 0 };
  }

  /** Records the newest note the person has seen; an older number never replaces a newer one. */
  async seeWhatsNew(userId: string, version: number): Promise<WhatsNewState> {
    await this.file.change(userId, (stored) => {
      if ((stored.whatsNew?.version ?? 0) < version)
        stored.whatsNew = { version, at: new Date(this.now()).toISOString() };
    });
    return this.whatsNewState(userId);
  }

  /** The id of the announcement the person closed last, if any. */
  async dismissedAnnouncement(userId: string): Promise<string | undefined> {
    return (await this.file.read(userId)).announcement?.id;
  }

  async dismissAnnouncement(userId: string, id: string): Promise<void> {
    await this.file.change(userId, (stored) => {
      stored.announcement = { id, at: new Date(this.now()).toISOString() };
    });
  }
}
