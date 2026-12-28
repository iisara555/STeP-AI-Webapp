// Teams an administrator sets on the web admin page (who is in which team), kept in <dataRoot>/ai-teams.json (0600).
// When the file exists its teams replace the settings file's `departments`, so usage can be split by team without
// editing ai-gateway.json on the server. A team keeps the monthly caps the settings file gave a department with the
// same id; the page itself never sets or changes a cap.
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Department, type AiGatewayConfig } from './config.ts';
import { readSettingsFile, writeSettingsFile, type SettingsFile } from './settings-file.ts';

const Saved = z
  .object({
    teams: z.array(Department).max(100),
    updatedAt: z.string().max(40).optional(),
    updatedBy: z.string().max(320).optional(),
  })
  .strict();
export type SavedTeams = z.infer<typeof Saved>;

const Email = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[^\s@]+@[^\s@]+$/)
  .max(320);

/** What the admin page sends: every team, each with its people. A team without an id is new. */
export const TeamsUpdate = z
  .object({
    teams: z
      .array(
        z
          .object({
            id: z
              .string()
              .regex(/^[a-z0-9][a-z0-9_-]{0,40}$/)
              .optional(),
            name: z.string().trim().min(1).max(120),
            members: z.array(Email).max(2_000),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();

/** Teams people picked for themselves in their own settings; the web Gateway sends them with a report request. */
export const ReportRequest = z
  .object({
    month: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .optional(),
    chosenTeams: z
      .array(
        z
          .object({
            id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,40}$/),
            name: z.string().trim().min(1).max(120),
            members: z.array(Email).max(2_000),
          })
          .strict(),
      )
      .max(100)
      .default([]),
  })
  .strict();
export type ChosenTeams = z.infer<typeof ReportRequest>['chosenTeams'];

/**
 * The team each person counts under in the report: the one an administrator put them in, else the one they picked. A
 * picked team that matches an administrator's team by id or name joins it. This is for the report only: caps follow
 * the administrator's teams (departmentOf), so nobody changes their own budget by picking another team.
 */
export function reportTeams(departments: AiGatewayConfig['departments'], chosen: ChosenTeams) {
  const names = new Map(departments.map((d) => [d.id, d.name]));
  const teamOf = new Map<string, string>();
  for (const team of chosen) {
    const name = team.name.toLowerCase();
    const same =
      departments.find((d) => d.id === team.id) ?? departments.find((d) => d.name.toLowerCase() === name);
    if (!same) names.set(team.id, team.name);
    for (const email of team.members) teamOf.set(email, same?.id ?? team.id);
  }
  for (const d of departments) for (const email of d.members) teamOf.set(email, d.id);
  return { names, teamOf };
}

export function withTeams(config: AiGatewayConfig, saved: SavedTeams): AiGatewayConfig {
  return { ...config, departments: saved.teams };
}

/**
 * The next saved teams from an update: ids kept or made, caps carried over from the current department with the same
 * id. Undefined with a Thai reason when a name repeats or a person is in two teams.
 */
export function nextTeams(
  current: AiGatewayConfig['departments'],
  update: z.infer<typeof TeamsUpdate>,
  by: string,
  at: string,
): { teams?: SavedTeams; problem?: string } {
  const names = update.teams.map((t) => t.name.toLowerCase());
  if (new Set(names).size !== names.length) return { problem: 'ชื่อทีมซ้ำกัน' };
  const members = update.teams.flatMap((t) => t.members);
  if (new Set(members).size !== members.length) return { problem: 'หนึ่งคนอยู่ได้ทีมเดียว' };
  const ids = update.teams.map((t) => t.id).filter(Boolean);
  if (new Set(ids).size !== ids.length) return { problem: 'รหัสทีมซ้ำกัน' };
  const teams = update.teams.map((t) => {
    const before = t.id ? current.find((d) => d.id === t.id) : undefined;
    return {
      id: t.id ?? `t-${randomBytes(4).toString('hex')}`,
      name: t.name,
      members: [...new Set(t.members)],
      ...(before?.monthlyUsd !== undefined ? { monthlyUsd: before.monthlyUsd } : {}),
      ...(before?.userMonthlyUsd !== undefined ? { userMonthlyUsd: before.userMonthlyUsd } : {}),
    };
  });
  return { teams: Saved.parse({ teams, updatedAt: at, updatedBy: by }) };
}

export type TeamsFile = SettingsFile<SavedTeams>;

/** Read again whenever the file changes; no file = no web-set teams. An invalid file throws. */
export const readTeams = (path: string): TeamsFile => readSettingsFile(path, Saved);
export const writeTeams = (path: string, teams: SavedTeams) => writeSettingsFile(path, teams);
