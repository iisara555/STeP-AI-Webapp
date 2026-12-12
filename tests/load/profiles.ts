// Load profiles (docs/performance/LOAD_TEST_REPORT.md). Each is a list of phases: how many synthetic employees are
// active and for how long. `--time-scale` shortens every phase for a quick rehearsal (0.1 = a tenth of the time).
export type Phase = { users: number; seconds: number };
export type Profile = {
  name: string;
  description: string;
  phases: Phase[];
  /** Answer shape for this profile; the defaults are a normal chat answer. */
  tokens?: number;
  tokensPerSecond?: number;
  thinkSeconds?: number;
};

const min = (n: number) => n * 60;

export const PROFILES: Record<string, Profile> = {
  baseline: { name: 'baseline', description: '1 คน 5 นาที', phases: [{ users: 1, seconds: min(5) }] },
  light: { name: 'light', description: '5 คน 10 นาที', phases: [{ users: 5, seconds: min(10) }] },
  normal: { name: 'normal', description: '10 คน 15 นาที', phases: [{ users: 10, seconds: min(15) }] },
  office: { name: 'office', description: '25 คน 30 นาที', phases: [{ users: 25, seconds: min(30) }] },
  peak: { name: 'peak', description: '50 คน 30 นาที', phases: [{ users: 50, seconds: min(30) }] },
  stress: { name: 'stress', description: '100 คน 15 นาที', phases: [{ users: 100, seconds: min(15) }] },
  spike: {
    name: 'spike',
    description: '5 → 100 คนทันที → 5 คน รวม 10 นาที',
    phases: [
      { users: 5, seconds: min(3) },
      { users: 100, seconds: min(4) },
      { users: 5, seconds: min(3) },
    ],
  },
  soak: { name: 'soak', description: '25 คน 2 ชั่วโมง', phases: [{ users: 25, seconds: min(120) }] },
  'soak-4h': { name: 'soak-4h', description: '25 คน 4 ชั่วโมง', phases: [{ users: 25, seconds: min(240) }] },
  'long-stream': {
    name: 'long-stream',
    description: '25 คน 60 นาที คำตอบยาว ~2,400 token (~2 นาทีต่อคำตอบ)',
    phases: [{ users: 25, seconds: min(60) }],
    tokens: 2400,
    tokensPerSecond: 20,
    thinkSeconds: 20,
  },
  ladder: {
    name: 'ladder',
    description: 'ขั้นบันได 10/25/50/100 คน ขั้นละ 3 นาที (หาเพดาน)',
    phases: [
      { users: 10, seconds: min(3) },
      { users: 25, seconds: min(3) },
      { users: 50, seconds: min(3) },
      { users: 100, seconds: min(3) },
    ],
  },
};

/** "10:60,25:60" → phases, for one-off runs. */
export function parsePhases(text: string): Phase[] {
  const phases = text.split(',').map((part) => {
    const [users, seconds] = part.split(':').map(Number);
    if (!Number.isSafeInteger(users) || users! < 1 || users! > 500 || !(seconds! > 0))
      throw new Error(`--phases เช่น 10:60,25:120 (คน:วินาที) ได้ "${part}"`);
    return { users: users!, seconds: seconds! };
  });
  if (!phases.length) throw new Error('--phases ว่าง');
  return phases;
}
