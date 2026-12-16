import type { Session } from '../../../harness/desktop/src/types.ts';
import type { PlanView } from './contract.ts';

/** The conversation's plan as the web's checklist shows it, or null when it has none. */
export function planView(session: Pick<Session, 'workPlan' | 'longTask'>): PlanView | null {
  const plan = session.workPlan;
  if (!plan?.tasks?.length) return null;
  const run = session.longTask;
  return {
    goal: plan.goal,
    tasks: plan.tasks.map((t) => ({
      title: t.title,
      status: t.status,
      ...(t.note ? { note: t.note } : {}),
      ...(t.comment ? { comment: t.comment } : {}),
    })),
    ...(plan.approvedAt ? { approvedAt: plan.approvedAt } : {}),
    ...(run
      ? {
          run: {
            status: run.status,
            rounds: run.rounds,
            maxRounds: run.maxRounds,
            ...(run.reason ? { reason: run.reason } : {}),
          },
        }
      : {}),
  };
}
/** Whether the plan still has tasks to do (not started or in progress). */
export const openTasks = (session: Pick<Session, 'workPlan'>) =>
  (session.workPlan?.tasks || []).some((t) => t.status === 'todo' || t.status === 'doing');
/** Whether "ทำต่อตามแผน" may run: open tasks, or blocked ones the employee may have answered since (as on Desktop). */
export const continuableTasks = (session: Pick<Session, 'workPlan'>) =>
  openTasks(session) || (session.workPlan?.tasks || []).some((t) => t.status === 'blocked');
