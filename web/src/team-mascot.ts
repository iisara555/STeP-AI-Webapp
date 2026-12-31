import { createContext } from 'react';
import { TEAMS } from '../../packages/harness-core/vendor/desktop/teams.ts';

// Public files stay outside the PWA install list. A new set gets a new digest under /assets/.
export const MASCOT_ROOT = '/assets/team-assistants/4da620400261';
export const MascotTeam = createContext('');

export function mascotTeamId(value = '') {
  const id = value.trim().toLowerCase().replace(/[ _]+/g, '-');
  return TEAMS.find((team) => team.id === id)?.id ?? '';
}

// One-shot reactions in tap order. Durations are given in frames at 24 fps.
export const GREETINGS = [
  ['greeting', 48],
  ['curiosity', 56],
  ['shy', 72],
  ['laugh', 56],
  ['proud', 60],
  ['doubt', 64],
  ['concern', 60],
  ['relief', 64],
] as const;
