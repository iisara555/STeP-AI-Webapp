// Which model a Workspace run uses for official-document work: Desktop's own rule (organizationDocumentModel), so a
// document form or an official-document Skill runs on the organization's document model (step-long) with its larger
// answer limit, and a model already set on the conversation is kept.
import { organizationDocumentModel } from '../../../harness/desktop/electron/organization-ai-config.ts';

export function documentModelForRun(
  grant: { model: string; documentModel?: string } | undefined,
  task: { central: boolean; drafting: boolean; skill?: string; chosenModel?: string; scheduled?: boolean },
): string | undefined {
  if (!grant?.documentModel || !task.central || task.scheduled) return undefined;
  return organizationDocumentModel(
    { preset: 'organization', model: grant.model, models: [{ id: grant.documentModel }] },
    { chosenModel: task.chosenModel, drafting: task.drafting, skill: task.skill },
  );
}
