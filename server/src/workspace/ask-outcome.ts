// How a finished engine run reads to the Gateway. Desktop's router sometimes answers with a question instead (which
// Skill, which form): the session then waits for the person's reply in the same conversation. That question is the
// run's answer, as in Desktop's chat, not a failure.
export function answeredStatus(session: { status?: string; clarification?: boolean }): string {
  return session.status === 'waiting' && session.clarification === true ? 'review' : String(session.status);
}

/** Only check a plan this request actually executed. Old plans must not turn unrelated chat answers into failures.
 * This is a checklist gate, not proof that every artifact or model claim is correct.
 */
export function planCompletionCode(
  session: {
    workPlan?: { approvedAt?: string; tasks?: { status?: string }[] };
    longTask?: { status?: string };
  },
  executedPlan: boolean,
): string | undefined {
  if (!executedPlan) return undefined;
  const plan = session.workPlan;
  if (!plan?.approvedAt || !plan.tasks?.length) return 'PLAN_INCOMPLETE';
  if (plan.tasks.some((task) => task.status === 'blocked')) return 'PLAN_BLOCKED';
  if (session.longTask?.status === 'budget') return 'LONG_TASK_BUDGET';
  if (plan.tasks.some((task) => task.status !== 'done')) return 'PLAN_INCOMPLETE';
  return session.longTask?.status === 'completed' ? undefined : 'PLAN_INCOMPLETE';
}
