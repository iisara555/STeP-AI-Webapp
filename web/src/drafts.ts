import type { DraftNode } from '../../packages/harness-core/vendor/desktop/draft.ts';
import type { Conversation } from '../../packages/harness-core/src/contracts.ts';

type Draft = {
  text: string;
  document?: DraftNode;
  savedText: string;
  savedDocument?: DraftNode;
  version: number;
  saving: boolean;
  staged?: boolean;
};

/** Whether a task has a saved draft: Cloud task lists say so with a flag, other rows carry the draft itself. */
export const hasDraft = (session: Pick<Conversation, 'draft' | 'has_draft'>) =>
  session.has_draft ?? Boolean(session.draft.trim());

export const draftDirty = (draft: Readonly<Draft>) =>
  draft.text !== draft.savedText || draft.document !== draft.savedDocument;
const fromSession = (session: Conversation): Draft => ({
  text: session.draft,
  savedText: session.draft,
  ...(session.draft_document && { document: session.draft_document, savedDocument: session.draft_document }),
  version: session.version,
  saving: false,
});

function withEdit(draft: Readonly<Draft>, text: string, document?: DraftNode): Draft {
  const { document: _previous, staged: _staged, ...state } = draft;
  return { ...state, text, ...(document && { document }) };
}

/** Unsaved drafts live only in the current account/tenant's App, never in browser storage. */
export class DraftBook {
  private entries = new Map<string, Draft>();
  private listeners = new Set<() => void>();
  private generation = 0;
  private change = 0;
  constructor(private tenant: string) {}

  revision = () => this.change;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private changed() {
    this.change++;
    this.listeners.forEach((listener) => listener());
  }
  get(session: Conversation): Readonly<Draft> {
    return this.entries.get(session.id) || fromSession(session);
  }
  hasUnsaved = () => {
    for (const draft of this.entries.values()) if (draft.saving || draftDirty(draft)) return true;
    return false;
  };
  receive(session: Conversation) {
    if (session.tenant_id !== this.tenant) return;
    const current = this.entries.get(session.id);
    // A remote read cannot discard local edits or regress an acknowledged save.
    if (current && (current.saving || draftDirty(current) || current.version >= session.version)) return;
    this.entries.set(session.id, fromSession(session));
    this.changed();
  }
  stage(session: Conversation, text: string) {
    if (session.tenant_id !== this.tenant) return;
    const current = this.get(session);
    if (current.saving || (draftDirty(current) && !current.staged) || current.text === text) return;
    this.entries.set(session.id, { ...withEdit(current, text), staged: true });
    this.changed();
  }
  edit(session: Conversation, text: string, document?: DraftNode) {
    if (session.tenant_id !== this.tenant) return;
    const current = this.get(session);
    if (text === current.text && document === current.document) return;
    this.entries.set(session.id, withEdit(current, text, document));
    this.changed();
  }
  async save(
    session: Conversation,
    write: (input: {
      tenant: string;
      id: string;
      version: number;
      draft: string;
      document?: DraftNode;
    }) => Promise<Conversation>,
  ) {
    if (session.tenant_id !== this.tenant) return;
    const current = this.get(session);
    if (current.saving) return;
    if (!draftDirty(current)) return session;
    const generation = this.generation;
    this.entries.set(session.id, { ...current, saving: true });
    this.changed();
    try {
      const result = await write({
        tenant: this.tenant,
        id: session.id,
        version: current.version,
        draft: current.text,
        ...(current.document && { document: current.document }),
      });
      const latest = this.entries.get(session.id);
      if (generation !== this.generation || !latest) return;
      if (result.id !== session.id || result.tenant_id !== this.tenant) throw new Error('ACCESS_DENIED');
      // Acknowledging A's save never replaces newer local text, even while viewing another task.
      const sameEdit = latest.text === current.text && latest.document === current.document;
      const saved = fromSession(result);
      this.entries.set(session.id, sameEdit ? saved : withEdit(saved, latest.text, latest.document));
      this.changed();
      return result;
    } finally {
      const latest = this.entries.get(session.id);
      if (generation === this.generation && latest?.saving) {
        this.entries.set(session.id, { ...latest, saving: false });
        this.changed();
      }
    }
  }
  forget(id: string) {
    if (this.entries.delete(id)) this.changed();
  }
  clear() {
    this.generation++;
    this.entries.clear();
    this.changed();
  }
}
