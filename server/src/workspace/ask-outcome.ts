// How a finished engine run reads to the Gateway. Desktop's router sometimes answers with a question instead (which
// Skill, which form): the session then waits for the person's reply in the same conversation. That question is the
// run's answer, as in Desktop's chat, not a failure.
export function answeredStatus(session: { status?: string; clarification?: boolean }): string {
  return session.status === 'waiting' && session.clarification === true ? 'review' : String(session.status);
}
