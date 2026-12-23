// Thinking levels a model takes, from OpenRouter's model list (`reasoning.supported_efforts`): what the web offers staff,
// and what a request is held to when the model behind a STeP name (or its stand-in) takes fewer levels.
import { z } from 'zod';

/** Lightest first. OpenRouter also lists `minimal` and `none`, which staff are not offered. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];
const isEffort = (value: unknown): value is Effort => EFFORTS.some((effort) => effort === value);

/** One catalog row's `reasoning`; any other shape counts as not listed, so it never hides the model itself. */
export const CatalogReasoning = z
  .object({
    supported_efforts: z.array(z.string()).nullish(),
    default_effort: z.string().nullish(),
    mandatory: z.boolean().nullish(),
  })
  .optional()
  .catch(undefined);

export type ModelReasoning = { efforts: Effort[]; default?: Effort; mandatory: boolean };

export function modelReasoning(row: z.infer<typeof CatalogReasoning>): ModelReasoning {
  // null = every level is accepted; left out = the model has no levels to choose.
  const listed = row?.supported_efforts;
  const efforts = listed === null ? [...EFFORTS] : EFFORTS.filter((effort) => listed?.includes(effort));
  return {
    efforts,
    ...(isEffort(row?.default_effort) ? { default: row.default_effort } : {}),
    mandatory: row?.mandatory === true,
  };
}

/** The request's `reasoning` as this model takes it; undefined = leave it out and let the model decide. */
export function reasoningFor(asked: unknown, model: ModelReasoning): unknown {
  const wanted = asked as { effort?: unknown; enabled?: unknown } | undefined;
  // A model that always thinks refuses "off" (asked for by the retry after an empty answer): its lightest level instead.
  if (wanted?.enabled === false && model.mandatory)
    return model.efforts.length ? { effort: model.efforts[0] } : undefined;
  if (!isEffort(wanted?.effort) || model.efforts.includes(wanted.effort)) return asked;
  if (!model.efforts.length) return undefined;
  const rank = EFFORTS.indexOf(wanted.effort);
  const effort = model.efforts.findLast((level) => EFFORTS.indexOf(level) <= rank) ?? model.efforts[0];
  return { ...wanted, effort };
}
