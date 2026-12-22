// A person's own profile and assistant preferences in Cloud Workspace (Desktop Settings: "โปรไฟล์และทีม",
// "ผู้ช่วยของคุณ"): what to call them, their team, and how the assistant talks. One small file per person, outside
// every Workspace; the Gateway hands each run the preferences so the engine words its answers as Desktop does.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { normalizeProfile } from '../../../packages/harness-core/src/assistant-profile.ts';
import { assertSafeText, type MemberProfile } from '../../../packages/harness-core/src/index.ts';
import { TEAMS } from '../../../packages/harness-core/vendor/desktop/teams.ts';
import { isProfilePhoto } from '../../../packages/harness-core/src/profile-photo.ts';
import { parse, UserId, type AskInput } from '../workspace/contract.ts';

export type StoredProfile = MemberProfile;

export class ProfileStore {
  constructor(
    private readonly dataRoot: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** The saved profile, or null before the person first saves one. */
  async get(userId: string): Promise<StoredProfile | null> {
    let raw: string;
    try {
      raw = await readFile(this.path(userId), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    const stored = JSON.parse(raw) as Partial<MemberProfile>;
    return {
      tenant_id: 'cloud',
      user_id: userId,
      ...normalizeProfile(stored),
      ...(isProfilePhoto(stored.avatar_image) ? { avatar_image: stored.avatar_image } : {}),
      updated_at: stored.updated_at,
    };
  }

  async save(userId: string, input: Partial<MemberProfile>): Promise<StoredProfile> {
    const picture = input.avatar_image ?? (await this.get(userId))?.avatar_image;
    const profile = {
      ...normalizeProfile(input),
      ...(isProfilePhoto(picture) ? { avatar_image: picture } : {}),
    };
    // Names and custom wording/dialect reach the AI prompt, so they follow the same credential checks as messages.
    assertSafeText(
      [
        profile.display_name,
        profile.assistant_name,
        profile.assistant_tone,
        profile.custom_language_style,
      ].join('\n'),
    );
    const updated_at = new Date(this.now()).toISOString();
    const file = this.path(userId);
    await mkdir(join(file, '..'), { recursive: true, mode: 0o700 });
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, JSON.stringify({ ...profile, updated_at }), { mode: 0o600, flag: 'wx' });
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
    return { tenant_id: 'cloud', user_id: userId, ...profile, updated_at };
  }

  private path(userId: string) {
    const owner = parse(UserId, userId, 'INVALID_ID');
    return join(resolve(this.dataRoot), 'users', owner, 'profile.json');
  }
}

export type ChosenTeam = { id: string; name: string };

/**
 * The main team each person picked (first-time setup or Settings), by email, for the administrator's usage page.
 * Someone with two sign-ins under one email counts as they were last seen.
 */
export async function chosenTeams(
  profiles: ProfileStore,
  accounts: { userId: string; email: string; lastSeen: string }[],
): Promise<Map<string, ChosenTeam>> {
  const picked = await Promise.all(
    accounts.map(async (account) => ({
      account,
      team: (await profiles.get(account.userId).catch(() => null))?.team,
    })),
  );
  const teams = new Map<string, ChosenTeam>();
  for (const { account, team: id } of picked.sort((a, b) =>
    a.account.lastSeen.localeCompare(b.account.lastSeen),
  )) {
    const team = TEAMS.find((entry) => entry.id === id);
    if (team) teams.set(account.email.toLowerCase(), { id: team.id, name: team.name });
  }
  return teams;
}

/** The preferences a run needs, in the names of Desktop's own settings (electron/service.ts `personal`). */
export function runPreferences(profile: StoredProfile | null): AskInput['preferences'] {
  if (!profile) return undefined;
  return {
    userName: profile.display_name,
    assistant: profile.assistant_name,
    team: profile.team,
    personality: profile.personality,
    assistantTone: profile.assistant_tone,
    chatLanguage: profile.chat_language,
    interactionStyle: profile.interaction_style,
    languageStyle: profile.language_style,
    ...(profile.custom_language_style ? { customLanguageStyle: profile.custom_language_style } : {}),
  };
}
