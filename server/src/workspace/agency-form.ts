// An agency's own Word form for a draft, as on Desktop (electron/main.ts "attachmentRole=template"): a private copy is
// kept with the task, the AI gets only the form's outline (headings, tables, columns), never the filled example, and
// the Word export is laid into the form with its fonts, margins, header and footer. Everything runs in the employee's
// own runtime; the reading and rendering are the pinned Harness's (document-template.ts).
import { lstat, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import {
  inspectDocumentTemplate,
  templateControlText,
} from '../../../harness/desktop/electron/document-template.ts';
import {
  DocumentTemplates,
  readTemplateSnapshot,
} from '../../../harness/desktop/electron/document-template-store.ts';
import { formRevisionCheck, parseRegister } from '../../../harness/desktop/src/qs-register.ts';
import type { Session } from '../../../harness/desktop/src/types.ts';
import { createFormFile } from '../office-files.ts';
import type { DraftForm, FormExport, FormExported } from './contract.ts';

type Tool = NonNullable<Session['documentTool']>;
type Store = ConstructorParameters<typeof DocumentTemplates>[0];
/** On the session: a form the draft follows in outline only, and why the export cannot use it. */
type FormSession = Session & { webFormProblem?: { name: string; problem: string } };

/** The AI may also read this Workspace's files itself; the form's filled example is not for it. */
const OUTLINE_NOTE =
  'The attached agency form is summarized above by the host. Do not open the form file with a tool: its filled names, numbers, dates and amounts are examples, not facts of this task.';

export class AgencyForms {
  private templates: DocumentTemplates;
  constructor(
    private store: Store,
    private filesDir: string,
    private harnessRoot: string,
  ) {
    this.templates = new DocumentTemplates(store);
  }

  /** Reads the form and keeps a copy with the task. A form that cannot be filled is told apart from a missing file. */
  async attach(sessionId: string, name: string, tool: Tool) {
    const bytes = await this.read(name);
    try {
      const { context, font } = await inspectDocumentTemplate(bytes, tool);
      return {
        template: this.templates.save(sessionId, bytes, tool, name, font),
        context: context + '\n' + OUTLINE_NOTE,
      };
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (!code.startsWith('DOCUMENT_TEMPLATE_')) throw error;
      return { problem: { name, problem: code } };
    }
  }

  /** The form a task already has, for a first draft asked again. */
  async again(session: Session) {
    const { context } = await inspectDocumentTemplate(this.templates.load(session), session.documentTool);
    return { template: session.documentTemplate!, context: context + '\n' + OUTLINE_NOTE };
  }

  view(session: FormSession): DraftForm | undefined {
    if (session.documentTemplate)
      return { name: session.documentTemplate.name, font: session.documentTemplate.font };
    return session.webFormProblem;
  }

  /** A template reference that still has its copy with this task. */
  kept(sessionId: string, template: Session['documentTemplate']) {
    const record = template && this.store.get<{ sessionId: string }>('document-template', template.key);
    return record?.sessionId === sessionId ? template : undefined;
  }

  setProblem(sessionId: string, problem: FormSession['webFormProblem']) {
    const session: FormSession = this.store.session(sessionId);
    if (!problem && !session.webFormProblem) return;
    if (problem) session.webFormProblem = problem;
    else delete session.webFormProblem;
    this.store.put('session', sessionId, session);
  }

  async export({ sessionId, text, document, thaiBreaks }: FormExport): Promise<FormExported> {
    const session = this.store.session(sessionId);
    const template = this.templates.load(session);
    const made = await createFormFile({
      template,
      documentTool: session.documentTool!,
      markdown: text,
      document,
      thaiBreaks,
    });
    const register = await readFile(
      join(this.harnessRoot, 'docs/knowledge/mis-iso-document-register.md'),
      'utf8',
    ).then(parseRegister, () => new Map());
    const revision = formRevisionCheck(await templateControlText(template), register);
    return {
      data: made.bytes.toString('base64'),
      name: session.documentTemplate!.name,
      font: session.documentTemplate!.font,
      ...(made.blanks ? { draftPending: made.blanks } : {}),
      ...(revision ? { revision } : {}),
    };
  }

  /** Copies of the forms go with the task they belong to. */
  remove(sessionId: string) {
    this.templates.remove(sessionId);
  }

  /** A top-level file of this Workspace, never a link to somewhere else. */
  private async read(name: string) {
    const path = join(await realpath(this.filesDir), name);
    const stat = await lstat(path).catch(() => undefined);
    if (!stat?.isFile() || stat.nlink !== 1) throw new Error('FILE_NOT_FOUND');
    return readTemplateSnapshot(path);
  }
}
