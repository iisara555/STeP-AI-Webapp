import type { FormAnswers } from './form-answers.ts';
import { lazy, Suspense, type ComponentProps, type Dispatch, type SetStateAction } from 'react';
import type { ChatMessage, Conversation, SourceRef } from '../../packages/harness-core/src/contracts.ts';
import type { DocumentToolId } from '../../packages/harness-core/vendor/desktop/document-tools.ts';
import type { InvitationPresentation } from '../../packages/harness-core/vendor/desktop/invitation.ts';
import { DraftReviewList } from '../../harness/desktop/src/draft-review-list.tsx';
import type { ViewProps } from './App.tsx';
import { Busy, Segmented, Skeleton } from './components.tsx';
import type { ExportChoice } from './DraftExport.tsx';
import { DraftHintBar } from './DraftHintBar.tsx';
import type { DraftImageLoader, prepareDraftImage } from './draft-images.ts';
import type { DraftBook } from './drafts.ts';
import type { FormExport } from './gateway.ts';
import type { HomeAssistant } from './home-intro.tsx';
import { BookOpen, FileText, Save, X } from './icons.tsx';
import { WorkspaceFiles } from './WorkspaceFiles.tsx';
import { History } from 'lucide-react';

// Word, PDF and the page preview load the Markdown reader, Garuda and layout only when a draft is exported or previewed.
const DraftExport = lazy(() => import('./DraftExport.tsx').then((m) => ({ default: m.DraftExport })));
const DraftEditor = lazy(() => import('./DraftEditor.tsx').then((m) => ({ default: m.DraftEditor })));
const DraftHistory = lazy(() => import('./DraftHistory.tsx').then((m) => ({ default: m.DraftHistory })));
const DraftPage = lazy(() => import('./DraftPage.tsx').then((m) => ({ default: m.DraftPage })));

type DraftPageProps = ComponentProps<typeof DraftPage>;
type DraftExportProps = ComponentProps<typeof DraftExport>;

/**
 * The task's work pane (ผลงาน) beside the chat: the draft with its history, views, sources and export, and the
 * Workspace documents tab. Chat.tsx keeps the state and opens it in the artifact slot; this only draws it.
 */
export function DraftPane({
  host,
  data,
  tenant,
  refresh,
  fail,
  session,
  messages,
  richDraft,
  active,
  onClose,
  workPanel,
  setWorkPanel,
  fileWorkspaceId,
  previewFileName,
  onClearRequestedFile,
  onAskFix,
  draftState,
  unsavedDraft,
  draft,
  setDraft,
  openDraft,
  draftHistory,
  setDraftHistory,
  draftView,
  setDraftView,
  checkedDraft,
  formatted,
  printDraft,
  draftTool,
  layoutTool,
  proposal,
  homeAssistant,
  onUsePrompt,
  importing,
  imageLinks,
  onRetryImport,
  loadDraftImage,
  exportChoice,
  setExportChoice,
  letterPresentation,
  setPresentation,
  missing,
  draftSources,
  openSource,
  saveInvitation,
  onSave,
}: Pick<ViewProps, 'host' | 'data' | 'tenant' | 'refresh' | 'fail'> & {
  session: Conversation;
  messages: ChatMessage[];
  /** Cloud Workspace or the demo: the rich editor, version history and the documents tab. */
  richDraft: boolean;
  /** The AI is writing in this task, so export waits. */
  active: boolean;
  onClose: () => void;
  workPanel: 'draft' | 'documents';
  setWorkPanel: Dispatch<SetStateAction<'draft' | 'documents'>>;
  fileWorkspaceId?: string;
  previewFileName: string | null;
  onClearRequestedFile: () => void;
  /** Puts a fix request for a Workspace file into the composer. */
  onAskFix: (request: string) => void;
  draftState: ReturnType<DraftBook['get']> | null;
  unsavedDraft: boolean | null;
  draft: string;
  setDraft: (value: string, document?: Conversation['draft_document']) => void;
  openDraft: (value: {
    text: string;
    document?: Conversation['draft_document'];
    sourceIndex?: number;
  }) => void;
  draftHistory: boolean;
  setDraftHistory: (open: boolean) => void;
  draftView: 'edit' | 'page' | 'markdown';
  setDraftView: Dispatch<SetStateAction<'edit' | 'page' | 'markdown'>>;
  checkedDraft: string;
  formatted: string;
  printDraft: DraftPageProps['richDocument'];
  draftTool?: DocumentToolId;
  layoutTool: DraftPageProps['documentTool'];
  proposal?: ChatMessage;
  homeAssistant?: HomeAssistant;
  /** Adds a hint's prompt to the composer without sending it. */
  onUsePrompt: (prompt: string) => void;
  importing: boolean;
  imageLinks: readonly unknown[];
  onRetryImport: () => void;
  loadDraftImage: DraftImageLoader;
  exportChoice: ExportChoice;
  setExportChoice: Dispatch<SetStateAction<ExportChoice>>;
  letterPresentation: DraftPageProps['presentation'];
  setPresentation: DraftExportProps['onPresentation'];
  missing: DraftExportProps['missing'];
  draftSources: SourceRef[];
  openSource: (ref: SourceRef) => Promise<void>;
  saveInvitation: (value: InvitationPresentation) => Promise<void>;
  onSave: () => void;
}) {
  return (
    <aside className="artifact-pane" aria-label="ผลงาน">
      <header className="artifact-header">
        {richDraft ? (
          <Segmented
            label="ผลงาน"
            className="segmented artifact-tabs"
            value={workPanel}
            onChange={setWorkPanel}
            options={[
              { value: 'draft', label: 'ร่างผลงาน' },
              { value: 'documents', label: 'เอกสาร' },
            ]}
          />
        ) : (
          <>
            <FileText size={17} />
            <strong>ผลงาน</strong>
          </>
        )}
        <button className="icon-button" onClick={onClose} aria-label="ปิดร่าง">
          <X size={17} />
        </button>
      </header>
      {workPanel === 'documents' && (
        <WorkspaceFiles
          key={session.id}
          host={host}
          data={data}
          tenant={tenant}
          workspaceId={session.workspace_id ?? null}
          fileWorkspaceId={fileWorkspaceId}
          requestedFileName={previewFileName}
          onClearRequestedFile={onClearRequestedFile}
          onAskFix={onAskFix}
          refresh={refresh}
          fail={fail}
        />
      )}
      <div
        className="artifact-draft"
        role={richDraft ? 'tabpanel' : undefined}
        aria-label={richDraft ? 'ร่างผลงาน' : undefined}
        hidden={workPanel !== 'draft'}
      >
        <div className="draft-title">
          <small>
            {draftState?.saving
              ? 'กำลังบันทึกร่าง'
              : unsavedDraft
                ? 'ร่างยังไม่บันทึก'
                : !draft.trim()
                  ? 'ยังไม่มีร่าง ใช้คำตอบเป็นร่าง หรือพิมพ์เองได้'
                  : `บันทึกเวอร์ชัน ${session.version - 1} แล้ว`}
          </small>
          {richDraft && (
            <button
              className="icon-button"
              aria-label="ประวัติเวอร์ชัน"
              aria-pressed={draftHistory}
              title="ประวัติเวอร์ชัน"
              onClick={() => setDraftHistory(!draftHistory)}
            >
              <History size={17} />
            </button>
          )}
        </div>
        {draftHistory && (
          <Suspense fallback={<Skeleton label="กำลังเปิดประวัติเวอร์ชัน" />}>
            <DraftHistory
              key={session.id}
              session={session}
              host={host}
              draft={draft}
              onRestore={openDraft}
            />
          </Suspense>
        )}
        <Segmented
          label="มุมมองร่าง"
          className="segmented draft-view"
          value={draftView}
          onChange={setDraftView}
          options={[
            { value: 'edit', label: 'แก้ไข' },
            { value: 'page', label: 'หน้ากระดาษ', disabled: !draft.trim() },
            ...(richDraft ? [{ value: 'markdown' as const, label: 'Markdown' }] : []),
          ]}
        />
        <DraftHintBar
          sessionId={session.id}
          title={session.title}
          draft={checkedDraft}
          documentTool={draftTool}
          brief={homeAssistant?.fullBrief}
          quietHours={homeAssistant?.inQuietHours}
          onUsePrompt={onUsePrompt}
        />
        <div className="draft-body">
          {proposal &&
            unsavedDraft &&
            (!draftState?.staged ||
              messages.some((m) => m.draftSummary && (m.index ?? -1) > (proposal.index ?? -1))) && (
              <p className="small muted" role="note">
                บันทึกร่างนี้ก่อน หากต้องการให้ AI แก้ไขต่อจากฉบับที่เปิดอยู่
              </p>
            )}
          {importing && <Busy label="กำลังเตรียมรูปภาพในร่าง" />}
          {!importing && imageLinks.length > 0 && (
            <div role="alert">
              ยังแนบรูปภาพในร่างไม่สำเร็จ โปรดตรวจสอบไฟล์ต้นฉบับหรือลิงก์รูปภาพก่อนส่งออก
              {!draftState?.document && (
                <button type="button" onClick={onRetryImport}>
                  ลองอีกครั้ง
                </button>
              )}
            </div>
          )}
          {richDraft && !importing && (
            <div className="rich-draft" hidden={draftView !== 'edit'}>
              {draftView === 'edit' || draftState?.document ? (
                <Suspense fallback={<Skeleton label="กำลังเปิดตัวแก้ไขร่าง" lines={6} />}>
                  <DraftEditor
                    key={session.id}
                    value={{ ...draftState!, text: formatted }}
                    onChange={(value) => setDraft(value.text, value.document)}
                    onUnavailable={() => setDraftView('markdown')}
                    onError={fail}
                    loadImage={loadDraftImage}
                    addImage={(image: Awaited<ReturnType<typeof prepareDraftImage>>) =>
                      host.call('session.addDraftImage', { id: session.id, ...image })
                    }
                  />
                </Suspense>
              ) : null}
            </div>
          )}
          {draftView === 'page' && draft.trim() && !importing ? (
            <Suspense fallback={<Skeleton label="กำลังจัดหน้า" lines={6} />}>
              <DraftPage
                draft={formatted}
                richDocument={printDraft}
                loadImage={loadDraftImage}
                documentTool={layoutTool}
                choice={exportChoice}
                presentation={letterPresentation}
              />
            </Suspense>
          ) : (
            (draftView === 'markdown' || !richDraft) && (
              <>
                {!richDraft && (
                  <div className="draft-tools" role="toolbar" aria-label="จัดรูปแบบร่าง">
                    {[
                      { label: 'หัวข้อ', text: '\n\n## หัวข้อ\n' },
                      { label: 'รายการ', text: '\n- รายการ\n' },
                      {
                        label: 'ตาราง',
                        text: '\n\n| หัวข้อ | รายละเอียด |\n| --- | --- |\n| รายการ | รอยืนยัน |\n',
                      },
                    ].map(({ label, text }) => (
                      <button key={label} className="quiet" onClick={() => setDraft(draft + text)}>
                        {label}
                      </button>
                    ))}
                  </div>
                )}
                {draftState?.document && (
                  <p className="draft-note">
                    การแก้ใน Markdown จะแทนที่รูปแบบเฉพาะของเอกสาร เช่น ขนาดรูปและคำบรรยาย
                  </p>
                )}
                <textarea
                  className="draft-editor markdown-editor"
                  aria-label={richDraft ? 'ร่าง Markdown' : 'ร่างเอกสาร'}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="ใช้คำตอบเป็นร่าง หรือเริ่มพิมพ์เองได้"
                />
              </>
            )
          )}
        </div>
        <DraftReviewList text={checkedDraft} />
        <details className="draft-sources">
          <summary>แหล่งอ้างอิงที่ใช้ ({draftSources.length})</summary>
          {draftSources.length ? (
            <ul>
              {draftSources.map((s) => (
                <li key={s.kind + s.id}>
                  <button onClick={() => void openSource(s)}>
                    <BookOpen size={12} />
                    {s.title}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="small muted">คำตอบในงานนี้ยังไม่ได้อ้างอิงเอกสารหรือความรู้องค์กร</p>
          )}
        </details>
        <Suspense
          fallback={
            <footer className="artifact-footer">
              <Busy label="กำลังเตรียมการส่งออก" />
            </footer>
          }
        >
          <DraftExport
            key={session.id}
            draft={formatted}
            missing={missing}
            unresolvedImages={imageLinks.length > 0}
            richDocument={printDraft}
            loadImage={loadDraftImage}
            title={session.title}
            documentTool={layoutTool}
            form={session.draft_form}
            exportForm={(input) =>
              host.call<FormExport>('session.exportForm', { tenant, id: session.id, ...input })
            }
            choice={exportChoice}
            onChoice={setExportChoice}
            presentation={letterPresentation}
            saveInvitation={saveInvitation}
            readFormAnswers={(link) => host.call<FormAnswers>('google.formAnswers', { link })}
            onPresentation={setPresentation}
            onError={fail}
            writing={active}
            leading={
              <button onClick={onSave} disabled={!unsavedDraft || draftState?.saving || importing}>
                <Save size={15} />
                บันทึก
              </button>
            }
          />
        </Suspense>
      </div>
    </aside>
  );
}
