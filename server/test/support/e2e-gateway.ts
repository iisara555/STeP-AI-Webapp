// A Gateway for the browser checks of Cloud Workspace mode (test/e2e/cloud-workspace.spec.ts). Real HTTP routes,
// runs and event stream; the runtime streams a scripted answer over a few seconds and no AI provider is called.
// It accepts one synthetic credential, never a Google account.
import type { AddressInfo } from 'node:net';
import { createAiProxy } from '../../src/ai-proxy/proxy.ts';
import { configFile } from '../../src/ai-proxy/config.ts';
import { internalTokens } from '../../src/ai-proxy/internal-token.ts';
import { UsageLedger } from '../../src/ai-proxy/ledger.ts';
import { SessionStore } from '../../src/gateway/sessions.ts';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Authenticator } from '../../src/gateway/auth.ts';
import { createGateway } from '../../src/gateway/http.ts';
import { DEFAULT_QUOTAS, RunService } from '../../src/gateway/runs.ts';
import { ResearchLimits } from '../../src/gateway/research-limits.ts';
import { skillLibrary } from '../../src/gateway/skills.ts';
import { SkillPublisher } from '../../src/gateway/skill-publisher.ts';
import { SkillProposalStore } from '../../src/gateway/skill-proposals.ts';
import { SkillWriter } from '../../src/gateway/skill-writer.ts';
import { FileStore } from '../../src/gateway/files.ts';
import { MemoryStore } from '../../src/gateway/memories.ts';
import { MemoryTool } from '../../src/gateway/memory-tool.ts';
import { AiNotes } from '../../src/gateway/ai-notes.ts';
import { LearningStore } from '../../src/gateway/learning.ts';
import { ProfileStore } from '../../src/gateway/profiles.ts';
import { OnboardingStore } from '../../src/gateway/onboarding.ts';
import { PushService } from '../../src/gateway/push.ts';
import { GreetingService } from '../../src/gateway/greetings.ts';
import { PersonalSkillStore } from '../../src/gateway/personal-skills.ts';
import { FeedbackService } from '../../src/gateway/feedback.ts';
import { FeedbackStore } from '../../src/gateway/feedback-store.ts';
import { ReceiptService } from '../../src/gateway/receipts.ts';
import { MeetingAudioService } from '../../src/gateway/meeting-audio.ts';
import { AdminPolicyStore } from '../../src/gateway/admin-policy.ts';
import { ScheduleService } from '../../src/gateway/schedules.ts';
import { KnowledgeService } from '../../src/gateway/knowledge.ts';
import { ReceiptPacketService } from '../../src/gateway/receipt-packets.ts';
import { QuotaStore } from '../../src/gateway/quota-store.ts';
import { Presence } from '../../src/gateway/presence.ts';
import { fileInvites } from '../../src/gateway/invites.ts';
import { Questions } from '../../../harness/desktop/electron/questions.ts';
import { inspectDocumentTemplate } from '../../../harness/desktop/electron/document-template.ts';
import { createFormFile } from '../../src/office-files.ts';
import type {
  AskResult,
  ConversationMessage,
  DraftState,
  RuntimeDriver,
  RuntimeEvent,
} from '../../src/workspace/contract.ts';
import { RuntimeManager } from '../../src/workspace/manager.ts';

export const E2E_GATEWAY_PORT = Number(process.env.STEP_E2E_GATEWAY_PORT ?? 8799);
export const E2E_TOKEN_SUB = 'e2e-employee';
const ORIGIN = process.env.STEP_E2E_ORIGIN ?? 'http://127.0.0.1:5175';
export const ANSWER = ['ติดต่อฝ่ายบุคคล', 'ได้ทางระบบ HR ', 'และอีเมลของทีม HD ', '(คำตอบสังเคราะห์)'];

/** A synthetic answer with what real answers carry: headings, lists, a table, code and a long paragraph. */
function richAnswer(i: number) {
  return [
    `## สรุปข้อ ${i + 1}`,
    '',
    'ระเบียบการลาพักผ่อนประจำปีกำหนดให้พนักงานลาได้ตามสิทธิ์ โดยต้องแจ้งหัวหน้างานล่วงหน้าและบันทึกในระบบ (ข้อความสังเคราะห์) '.repeat(
      3,
    ),
    '',
    '- ยื่นคำขอผ่านระบบ HR',
    '- แจ้งหัวหน้างานอย่างน้อย 3 วันทำการ',
    '- **สะสมวันลา**ได้ไม่เกินที่ระเบียบกำหนด',
    '',
    '| รายการ | จำนวนวัน | หมายเหตุ |',
    '| --- | ---: | --- |',
    '| ปีแรก | 6 | ตามสัญญา |',
    '| ปีที่ 2 ขึ้นไป | 10 | สะสมได้ |',
    '',
    '```ts',
    `const days = ${i % 10} + 6;`,
    '```',
  ].join('\n');
}

/** About 12,000 characters of Markdown in ~600 small pieces, like a long answer streaming in. */
function longAnswerPieces() {
  const text = Array.from({ length: 20 }, (_, i) => richAnswer(i)).join('\n\n');
  const pieces: string[] = [];
  for (let i = 0; i < text.length; i += 20) pieces.push(text.slice(i, i + 20));
  return pieces;
}

function scriptedDriver(): RuntimeDriver {
  type ScriptedConversation = {
    title: string;
    messages: ConversationMessage[];
    draft: string;
    sourceIndex?: number;
    documentTool?: string;
    documentVariant?: string;
    images?: Map<string, string>;
    document?: DraftState['document'];
    form?: DraftState['form'];
    invitation?: DraftState['invitation'];
    formBytes?: Buffer;
    revision: number;
    pinned?: boolean;
    claimPacketId?: string;
    updatedAt: string;
  };
  const plans = new Map<string, unknown>();
  const notebooks = new Map<string, { text: string; at: string }[]>();
  const workspaceConversations = new Map<string, Map<string, ScriptedConversation>>();
  const running = new Map<string, () => void>();
  let next = 0;
  return {
    async start({ workspaceId, filesDir }) {
      // Keep each workspace's conversations available after its runtime restarts.
      const conversations =
        workspaceConversations.get(workspaceId) ?? new Map<string, ScriptedConversation>();
      workspaceConversations.set(workspaceId, conversations);
      const listeners = new Set<(event: RuntimeEvent) => void>();
      let exit: (code: number | null) => void = () => {};
      const emit = (event: RuntimeEvent) => listeners.forEach((listener) => listener(event));
      const questions = new Questions((event) => emit(event as unknown as RuntimeEvent));
      return {
        health: async () => ({ ok: true, workspaceId }),
        onExit: (listener) => void (exit = listener),
        onEvent: (listener) => void listeners.add(listener),
        stop: async () => exit(0),
        call: (async (method: string, params: any) => {
          if (method === 'connect') return { ok: true };
          if (method === 'newConversation') {
            const sessionId = `e2e${++next}`;
            conversations.set(sessionId, {
              title: params?.title || '',
              messages: [],
              draft: '',
              revision: 0,
              ...(params?.claimPacketId ? { claimPacketId: params.claimPacketId } : {}),
              updatedAt: new Date().toISOString(),
            });
            return { sessionId };
          }
          if (method === 'importConversations') {
            const fresh = params.chats.filter((chat: any) => !conversations.has(chat.id));
            for (const chat of fresh)
              conversations.set(chat.id, {
                title: chat.title,
                messages: chat.messages.map(({ role, text }: any) => ({ role, text })),
                draft: chat.draft?.text ?? '',
                revision: chat.draft ? 1 : 0,
                updatedAt: chat.updatedAt ?? new Date().toISOString(),
              });
            return { imported: fresh.length, skipped: params.chats.length - fresh.length };
          }
          if (method === 'forkConversation') {
            const source = conversations.get(params.sessionId);
            if (!source) throw new Error('CONVERSATION_NOT_FOUND');
            if (running.has(params.sessionId)) throw new Error('RUN_ALREADY_ACTIVE');
            const sessionId = `e2e${++next}`;
            conversations.set(sessionId, { ...structuredClone(source), title: source.title + ' (fork)' });
            return { sessionId };
          }
          if (method === 'conversations')
            return [...conversations].map(([id, c]) => ({
              id,
              title: c.title,
              status: running.has(id) ? 'running' : c.messages.length ? 'review' : 'idle',
              updatedAt: c.updatedAt,
              ...(c.pinned ? { pinned: true } : {}),
              ...(c.claimPacketId ? { claimPacketId: c.claimPacketId } : {}),
            }));
          if (method === 'messages')
            return (conversations.get(params.sessionId)?.messages ?? []).map((m, index) => ({ ...m, index }));
          if (method === 'editConversation') {
            const conversation = conversations.get(params.sessionId);
            if (!conversation) throw new Error('CONVERSATION_NOT_FOUND');
            if (params.title !== undefined) conversation.title = params.title;
            if (params.pinned !== undefined) conversation.pinned = params.pinned;
            return {
              id: params.sessionId,
              title: conversation.title,
              status: 'review',
              pinned: conversation.pinned,
            };
          }
          if (method === 'deleteConversation') {
            if (running.has(params.sessionId)) throw new Error('RUN_ALREADY_ACTIVE');
            if (!conversations.delete(params.sessionId)) throw new Error('CONVERSATION_NOT_FOUND');
            return { ok: true };
          }
          if (method === 'feedback') {
            const message = conversations.get(params.sessionId)?.messages[params.index];
            if (message?.role !== 'assistant') throw new Error('INVALID_INPUT');
            if (params.rating) message.feedback = params.rating;
            else delete message.feedback;
            return { rating: params.rating };
          }
          if (method === 'addDraftImage' || method === 'draftImage') {
            const conversation = conversations.get(params.sessionId);
            if (!conversation) throw new Error('CONVERSATION_NOT_FOUND');
            const images = (conversation.images ??= new Map<string, string>());
            if (method === 'addDraftImage') {
              const assetId = crypto.randomUUID();
              images.set(assetId, params.data);
              return { assetId, widthCm: 12, alt: '' };
            }
            const data = images.get(params.assetId);
            if (!data) throw new Error('DOCUMENT_IMAGE_NOT_FOUND');
            const bytes = Buffer.from(data, 'base64');
            return { data, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
          }
          if (method === 'draft' || method === 'saveDraft' || method === 'saveInvitation') {
            const conversation = conversations.get(params.sessionId);
            if (!conversation) throw new Error('CONVERSATION_NOT_FOUND');
            if (method === 'saveInvitation') conversation.invitation = params.invitation;
            if (method === 'saveDraft') {
              if (params.revision !== conversation.revision) throw new Error('DRAFT_CONFLICT');
              conversation.draft = params.text;
              conversation.sourceIndex = params.sourceIndex;
              conversation.document = params.document;
              conversation.revision++;
            }
            return {
              text: conversation.draft,
              sourceIndex: conversation.sourceIndex,
              documentTool: conversation.documentTool,
              documentVariant: conversation.documentVariant,
              revision: conversation.revision,
              document: conversation.document,
              form: conversation.form,
              invitation: conversation.invitation,
            };
          }
          // The real reader and exporter on a synthetic form, so the browser check opens a real Word file.
          if (method === 'exportForm') {
            const { formBytes: template, form, documentTool } = conversations.get(params.sessionId)!;
            if (!template) throw new Error('DOCUMENT_TEMPLATE_NOT_FOUND');
            const made = await createFormFile({
              template,
              documentTool: documentTool!,
              markdown: params.text,
              document: params.document,
              thaiBreaks: params.thaiBreaks,
            });
            return {
              data: made.bytes.toString('base64'),
              name: form!.name,
              font: form!.font!,
              ...(made.blanks ? { draftPending: made.blanks } : {}),
            };
          }
          if (method === 'plan') return plans.get(params.sessionId) ?? null;
          if (method === 'approvePlan') {
            const current = plans.get(params.sessionId) as any;
            if (!current?.tasks?.length) throw new Error('PLAN_REQUIRED');
            const nextPlan = { ...current, approvedAt: current.approvedAt || new Date().toISOString() };
            plans.set(params.sessionId, nextPlan);
            emit({ sessionId: params.sessionId, type: 'plan', plan: nextPlan } as any);
            return nextPlan;
          }
          if (method === 'commentPlanTask') {
            const current = plans.get(params.sessionId) as any;
            if (!current?.tasks?.[params.taskIndex]) throw new Error('PLAN_TASK_UNKNOWN');
            const comment = String(params.comment || '').trim();
            const tasks = current.tasks.map((t: any, i: number) => {
              if (i !== params.taskIndex) return t;
              const copy = { ...t };
              if (comment) copy.comment = comment;
              else delete copy.comment;
              return copy;
            });
            const nextPlan = { ...current, tasks };
            plans.set(params.sessionId, nextPlan);
            emit({ sessionId: params.sessionId, type: 'plan', plan: nextPlan } as any);
            return nextPlan;
          }
          if (method === 'chatNotes' || method === 'chatNotesSave') {
            if (method === 'chatNotesSave')
              notebooks.set(
                params.sessionId,
                [...new Set((params.notes as string[]).map((n) => n.trim()).filter(Boolean))].map((text) => ({
                  text,
                  at: new Date().toISOString(),
                })),
              );
            return {
              notes: notebooks.get(params.sessionId) ?? [],
              documents: plans.has(params.sessionId) ? ['คู่มือการจัดอบรม (สังเคราะห์)'] : [],
            };
          }
          if (method === 'answerQuestion') {
            questions.respond(params.questionId, params.answer);
            return { ok: true };
          }
          if (method === 'cancel') {
            running.get(params.sessionId)?.();
            return { ok: true };
          }
          if (method === 'ask') {
            const conversation = conversations.get(params.sessionId)!;
            conversation.title ||= params.text.slice(0, 60);
            conversation.messages.push({ role: 'user', text: params.text, at: new Date().toISOString() });
            conversation.updatedAt = new Date().toISOString();
            const started = Date.now();
            if (params.documentVariant === 'invitation')
              conversation.invitation = params.documentInvitation ?? { rsvpUrl: '', venueUrl: '' };
            if (params.documentForm) {
              const template = await readFile(join(filesDir, params.documentForm));
              try {
                const { font } = await inspectDocumentTemplate(template, params.documentTool);
                conversation.form = { name: params.documentForm, font };
                conversation.formBytes = template;
              } catch (error) {
                conversation.form = { name: params.documentForm, problem: (error as Error).message };
              }
            }
            if (params.documentTool && params.text.includes('__E2E_FORMAT__')) {
              conversation.documentTool = params.documentTool;
              conversation.documentVariant = params.documentVariant;
              const body = params.text.split('__E2E_FORMAT__')[1].trim();
              const answer =
                '<document_draft>\n' +
                body +
                '\n</document_draft>\n<document_review>ReviewOnly</document_review>';
              conversation.messages.push({
                role: 'assistant',
                text: answer,
                at: new Date().toISOString(),
                draftSummary: true,
                documentTool: params.documentTool,
                documentVariant: params.documentVariant,
              });
              return { sessionId: params.sessionId, status: 'review', answer, sources: [] };
            }
            if (params.documentTool === 'memo' && params.text.includes('__E2E_CHAT_MEMO__')) {
              const answer = [
                '<document_draft>',
                '```markdown',
                '# บันทึกข้อความ',
                '',
                'ส่วนราชการ หน่วยงานสังเคราะห์',
                'เรื่อง กิจกรรมสังเคราะห์',
                '',
                'ขอเสนอ **รายการสังเคราะห์** เพื่อพิจารณา',
                '',
                '- ตรวจสอบอุปกรณ์',
                '- จัดเตรียมสถานที่',
                '',
                '| รายการ | จำนวน |',
                '| --- | --- |',
                '| อุปกรณ์สังเคราะห์ | 10 |',
                '```',
                '</document_draft>',
                '<document_review>',
                'ยืนยันผู้รับผิดชอบกิจกรรม',
                '</document_review>',
              ].join('\n');
              conversation.messages.push({ role: 'assistant', text: answer, at: new Date().toISOString() });
              return { sessionId: params.sessionId, status: 'review', answer, sources: [] };
            }
            // An approved plan the AI could not finish in one request (phase 4 of the long-chat plan), then carried on
            // with "ทำต่อตามแผน" (continuePlan): no new message, the checklist follows the plan events.
            if (params.workflow === 'plan') {
              const plan = {
                goal: params.text.slice(0, 80) || 'วางแผนงานสังเคราะห์',
                tasks: [
                  { title: 'สำรวจข้อมูลและเอกสารอ้างอิงที่เกี่ยวข้อง', status: 'todo' as const },
                  { title: 'สรุปข้อเสนอและร่างเอกสารฉบับแรก', status: 'todo' as const },
                  { title: 'ตรวจสอบความถูกต้องก่อนอนุมัติส่งต่อ (ผู้มีอำนาจ)', status: 'todo' as const },
                ],
              };
              plans.set(params.sessionId, plan);
              emit({ sessionId: params.sessionId, type: 'plan', plan } as any);
              const answer =
                'ร่างแผนงาน 3 ขั้นตอนให้ตรวจสอบแล้ว สามารถเพิ่มหมายเหตุในแต่ละข้อหรือกด "อนุมัติและเริ่มทำตามแผน" ได้ทันทีครับ';
              emit({ sessionId: params.sessionId, type: 'delta', text: answer });
              conversation.messages.push({ role: 'assistant', text: answer, at: new Date().toISOString() });
              return { sessionId: params.sessionId, status: 'review', answer, sources: [] };
            }
            if (params.continuePlan || String(params.text || '').includes('__E2E_PLAN__')) {
              if (params.continuePlan) conversation.messages.pop();
              const finished = Boolean(params.continuePlan);
              const plan = {
                goal: 'รายงานสรุปการอบรม',
                tasks: [
                  { title: 'อ่านเอกสารการอบรม', status: 'done', note: 'อ่านครบ 3 ไฟล์' },
                  { title: 'ร่างรายงานสรุป', status: finished ? 'done' : 'todo' },
                ],
                approvedAt: '2026-12-05T03:00:00.000Z',
                run: finished
                  ? { status: 'completed', rounds: 1, maxRounds: 3, reason: 'completed' }
                  : { status: 'budget', rounds: 3, maxRounds: 3, reason: 'budget' },
              };
              plans.set(params.sessionId, plan);
              emit({ sessionId: params.sessionId, type: 'plan', plan } as any);
              const answer = finished ? 'ร่างรายงานสรุปเสร็จแล้ว' : 'อ่านเอกสารครบแล้ว ยังเหลือร่างรายงาน';
              emit({ sessionId: params.sessionId, type: 'delta', text: answer });
              conversation.messages.push({ role: 'assistant', text: answer, at: new Date().toISOString() });
              return { sessionId: params.sessionId, status: 'review', answer, sources: [] };
            }
            // A file the AI made in the Workspace (doc_create/slides_create): the answer links it as a card.
            if (String(params.text || '').includes('__E2E_OFFICE_FILE__')) {
              await writeFile(join(filesDir, 'synthetic-report.docx'), 'synthetic office file');
              const answer = `ทำไฟล์ Word ให้แล้ว\n\n[synthetic-report.docx](step-file://${encodeURIComponent('synthetic-report.docx')})`;
              emit({ sessionId: params.sessionId, type: 'delta', text: answer });
              conversation.messages.push({ role: 'assistant', text: answer, at: new Date().toISOString() });
              return { sessionId: params.sessionId, status: 'review', answer, sources: [] };
            }
            // A web page the AI made (artifact_save, kind html): the chat opens it in its closed frame.
            const webApp = /__E2E_WEB_APP__(:error)?/.exec(String(params.text || ''));
            if (webApp) {
              const broken = Boolean(webApp[1]);
              const name = broken ? 'synthetic-broken.html' : 'synthetic-cube.html';
              await writeFile(
                join(filesDir, name),
                broken
                  ? '<!DOCTYPE html><html><head></head><body><p>หน้าทดลอง</p><script>missingFunction();</script></body></html>'
                  : `<!DOCTYPE html><html lang="th"><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;height:100%;background:#fffdf5;font-family:system-ui}p{position:fixed;top:12px;left:16px;margin:0}</style></head>
<body><p>ลูกบาศก์ทดลอง ลากเพื่อหมุน</p><script type="module">
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
const r = new THREE.WebGLRenderer({ antialias: true, alpha: true });
r.setSize(innerWidth, innerHeight); document.body.appendChild(r.domElement);
const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 100);
cam.position.set(2.4, 1.8, 3); new OrbitControls(cam, r.domElement);
const cube = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.4, 1.4), new THREE.MeshStandardMaterial({ color: 0xf5c518 }));
cube.rotation.set(0.5, 0.7, 0); scene.add(cube, new THREE.AmbientLight(0xffffff, 0.6));
const sun = new THREE.DirectionalLight(0xffffff, 2); sun.position.set(3, 4, 2); scene.add(sun);
r.render(scene, cam); window.__ok = 'three ' + THREE.REVISION;
addEventListener('resize', () => { r.setSize(innerWidth, innerHeight); cam.aspect = innerWidth / innerHeight; cam.updateProjectionMatrix(); r.render(scene, cam); });
</script></body></html>`,
              );
              // Like DeepSeek on 2026-12-27: the tool's result typed back into the answer; the chat must not show it.
              const echo = `[tool_result]{"ok":true,"result":{"traceId":"e2e","text":"{\\"path\\":\\"${name}\\",\\"saved\\":true}"}}\n\n`;
              const answer = `${echo}ทำหน้าเว็บให้แล้ว กดเพื่อเปิดลองข้างแชต\n\n[${name}](step-file://${encodeURIComponent(name)})`;
              emit({ sessionId: params.sessionId, type: 'delta', text: answer });
              conversation.messages.push({ role: 'assistant', text: answer, at: new Date().toISOString() });
              return { sessionId: params.sessionId, status: 'review', answer, sources: [] };
            }
            if (String(params.text || '').includes('__E2E_RICH_QUESTION__')) {
              const abort = new AbortController();
              running.set(params.sessionId, () => abort.abort());
              return (async (): Promise<AskResult> => {
                try {
                  const picked = await questions.ask(
                    params.sessionId,
                    'ต้องการสรุปข้อมูลในรูปแบบไหน',
                    ['แบบตารางสรุป', 'แบบรายการสั้น'],
                    abort.signal,
                  );
                  if (abort.signal.aborted) {
                    return {
                      sessionId: params.sessionId,
                      status: 'cancelled',
                      code: 'CANCELLED',
                      sources: [],
                    };
                  }
                  const rich = [
                    '> [!NOTE]',
                    '> เลือกรูปแบบ: ' + (picked || 'ไม่ได้เลือก'),
                    '',
                    'ค่าใช้จ่ายรวม $100 + 25 = 125$ บาท',
                    '',
                    '```mermaid',
                    'flowchart TD',
                    '  A[เริ่มต้น] --> B[ตรวจเอกสาร]',
                    '```',
                  ].join('\n');
                  emit({ sessionId: params.sessionId, type: 'delta', text: rich });
                  const ms = Date.now() - started;
                  conversation.messages.push({
                    role: 'assistant',
                    text: rich,
                    at: new Date().toISOString(),
                    ms,
                  });
                  conversation.updatedAt = new Date().toISOString();
                  return { sessionId: params.sessionId, status: 'review', answer: rich, sources: [] };
                } catch {
                  return { sessionId: params.sessionId, status: 'cancelled', code: 'CANCELLED', sources: [] };
                } finally {
                  running.delete(params.sessionId);
                }
              })();
            }
            // Browser performance checks (tests/e2e/web-vitals.spec.ts): a long conversation appears at once, or a long
            // rich answer streams in small pieces, so rendering cost can be measured without an AI provider.
            const seed = /__E2E_SEED_LONG__:(\d{1,4})/.exec(String(params.text || ''));
            if (seed) {
              conversation.messages.pop();
              for (let i = 0; i < Number(seed[1]); i++) {
                conversation.messages.push({
                  role: 'user',
                  text: `คำถามทดสอบที่ ${i + 1}`,
                  at: new Date().toISOString(),
                });
                conversation.messages.push({
                  role: 'assistant',
                  text: richAnswer(i),
                  at: new Date().toISOString(),
                });
              }
              const answer = richAnswer(Number(seed[1]));
              conversation.messages.push({ role: 'assistant', text: answer, at: new Date().toISOString() });
              emit({ sessionId: params.sessionId, type: 'delta', text: answer });
              return { sessionId: params.sessionId, status: 'review', answer, sources: [] };
            }
            // Deep Research ("ค้นลึก"): progress lines while the web is searched, then a report with sources.
            if (params.workflow === 'research') {
              const steps = [
                'วางแผนการค้นคว้า',
                'ค้นรอบ 1: 4 คำค้น',
                'อ่าน 5 หน้า',
                'เขียนรายงานจาก 5 แหล่ง',
              ];
              return new Promise<AskResult>((done) => {
                let index = 0;
                emit({ sessionId: params.sessionId, type: 'activity', text: steps[index++] });
                const timer = setInterval(() => {
                  if (index < steps.length) {
                    emit({ sessionId: params.sessionId, type: 'activity', text: steps[index++] });
                    return;
                  }
                  clearInterval(timer);
                  running.delete(params.sessionId);
                  const answer = [
                    '## สรุป',
                    'แนวทางลดขยะในงานอบรมเริ่มจากงดภาชนะใช้ครั้งเดียว [1] และแยกขยะตามประเภท [2] (รายงานสังเคราะห์)',
                    '',
                    '## แหล่งอ้างอิง',
                    '[1] [คู่มือสังเคราะห์](https://example.org/a)',
                    '[2] [ประกาศสังเคราะห์](https://example.go.th/b)',
                  ].join('\n');
                  emit({ sessionId: params.sessionId, type: 'delta', text: answer });
                  conversation.messages.push({
                    role: 'assistant',
                    text: answer,
                    at: new Date().toISOString(),
                  });
                  done({ sessionId: params.sessionId, status: 'review', answer, sources: [] });
                }, 600);
                running.set(params.sessionId, () => {
                  clearInterval(timer);
                  running.delete(params.sessionId);
                  done({ sessionId: params.sessionId, status: 'cancelled', code: 'CANCELLED', sources: [] });
                });
              });
            }
            if (String(params.text || '').includes('__E2E_TOOL_STEPS__')) {
              // Synthetic tool calls for the chat's tool card: a search, a page that fails, then a table.
              const calls = [
                { tool: 'web_search', label: 'กำลังค้นเว็บ', target: 'อัตราเบี้ยเลี้ยงสังเคราะห์', ok: true },
                {
                  tool: 'web_fetch',
                  label: 'กำลังอ่านเว็บ',
                  target: 'example.org/travel',
                  ok: false,
                  code: 'WEB_READ_LIMIT',
                },
                {
                  tool: 'sheet_read',
                  label: 'กำลังอ่านตาราง',
                  target: 'ค่าเดินทางสังเคราะห์.xlsx',
                  ok: true,
                },
              ];
              return new Promise<AskResult>((done) => {
                let index = 0;
                let open: ((typeof calls)[number] & { id: string }) | undefined;
                const tick = () => {
                  if (open) {
                    const { id, tool, label, target, ok, code } = open;
                    emit({
                      sessionId: params.sessionId,
                      type: 'tool',
                      step: { id, phase: 'end', tool, label, target, ok, ...(code ? { code } : {}) },
                    });
                    open = undefined;
                  }
                  const call = calls[index++];
                  if (!call) return false;
                  open = { ...call, id: `e2e-tool-${index}` };
                  emit({ sessionId: params.sessionId, type: 'activity', text: call.label });
                  emit({
                    sessionId: params.sessionId,
                    type: 'tool',
                    step: {
                      id: open.id,
                      phase: 'start',
                      tool: call.tool,
                      label: call.label,
                      target: call.target,
                    },
                  });
                  return true;
                };
                const timer = setInterval(() => {
                  if (tick()) return;
                  clearInterval(timer);
                  running.delete(params.sessionId);
                  const answer = 'เบี้ยเลี้ยงสังเคราะห์วันละ 240 บาท (คำตอบสังเคราะห์)';
                  conversation.messages.push({
                    role: 'assistant',
                    text: answer,
                    at: new Date().toISOString(),
                  });
                  conversation.updatedAt = new Date().toISOString();
                  done({ sessionId: params.sessionId, status: 'review', answer, sources: [] });
                }, 2500);
                running.set(params.sessionId, () => {
                  clearInterval(timer);
                  running.delete(params.sessionId);
                  done({ sessionId: params.sessionId, status: 'cancelled', code: 'CANCELLED', sources: [] });
                });
              });
            }
            if (String(params.text || '').includes('__E2E_ACTIVITY_TIMELINE__')) {
              const steps = [
                'กำลังค้นหาเอกสารที่เกี่ยวข้อง',
                'กำลังเทียบข้อมูลกับระเบียบล่าสุด',
                'กำลังร่างคำตอบสรุป',
              ];
              return new Promise<AskResult>((done) => {
                let index = 0;
                emit({ sessionId: params.sessionId, type: 'activity', text: steps[index++] });
                const timer = setInterval(() => {
                  if (index < steps.length) {
                    emit({ sessionId: params.sessionId, type: 'activity', text: steps[index++] });
                    return;
                  }
                  clearInterval(timer);
                  running.delete(params.sessionId);
                  const answer = 'สรุปขั้นตอนเสร็จเรียบร้อยแล้วครับ (คำตอบสังเคราะห์)';
                  conversation.messages.push({
                    role: 'assistant',
                    text: answer,
                    at: new Date().toISOString(),
                    ms: Date.now() - started,
                  });
                  conversation.updatedAt = new Date().toISOString();
                  done({ sessionId: params.sessionId, status: 'review', answer, sources: [] });
                }, 2200);
                running.set(params.sessionId, () => {
                  clearInterval(timer);
                  running.delete(params.sessionId);
                  done({ sessionId: params.sessionId, status: 'cancelled', code: 'CANCELLED', sources: [] });
                });
              });
            }
            if (String(params.text || '').includes('__E2E_LONG_STREAM__')) {
              const pieces = longAnswerPieces();
              return new Promise<AskResult>((done) => {
                let index = 0;
                const timer = setInterval(() => {
                  if (index < pieces.length)
                    return emit({ sessionId: params.sessionId, type: 'delta', text: pieces[index++] });
                  clearInterval(timer);
                  running.delete(params.sessionId);
                  const answer = pieces.join('');
                  conversation.messages.push({
                    role: 'assistant',
                    text: answer,
                    at: new Date().toISOString(),
                  });
                  done({ sessionId: params.sessionId, status: 'review', answer, sources: [] });
                }, 20);
                running.set(params.sessionId, () => {
                  clearInterval(timer);
                  running.delete(params.sessionId);
                  done({ sessionId: params.sessionId, status: 'cancelled', code: 'CANCELLED', sources: [] });
                });
              });
            }
            return new Promise<AskResult>((done) => {
              let index = 0;
              const timer = setInterval(() => {
                if (index < ANSWER.length)
                  return emit({ sessionId: params.sessionId, type: 'delta', text: ANSWER[index++] });
                clearInterval(timer);
                running.delete(params.sessionId);
                const answer = ANSWER.join('');
                const ms = Date.now() - started;
                // Desktop's saved thinking: one stage with a reasoning note, shown folded above the answer.
                conversation.messages.push({
                  role: 'assistant',
                  text: answer,
                  at: new Date().toISOString(),
                  ms,
                  thinking: {
                    ms,
                    steps: [
                      { title: '', ms, notes: [{ title: 'ทบทวนโจทย์', text: 'หาช่องทางติดต่อฝ่ายบุคคล' }] },
                    ],
                  },
                });
                conversation.updatedAt = new Date().toISOString();
                done({
                  sessionId: params.sessionId,
                  status: 'review',
                  answer,
                  sources: ['HR Service Channels · ช่องทางตามเรื่อง'],
                });
              }, 900);
              running.set(params.sessionId, () => {
                clearInterval(timer);
                running.delete(params.sessionId);
                done({ sessionId: params.sessionId, status: 'cancelled', code: 'CANCELLED', sources: [] });
              });
            });
          }
          throw new Error('UNKNOWN_METHOD');
        }) as any,
      };
    },
  };
}

const dataRoot = await mkdtemp(join(tmpdir(), 'step-e2e-gateway-'));
const e2ePolicy = new AdminPolicyStore(dataRoot);
const manager = new RuntimeManager({ dataRoot, driver: scriptedDriver() });
const files = new FileStore(manager);
const invitesFile = join(dataRoot, 'invites.txt');
await writeFile(invitesFile, 'e2e@step.example\nadmin@step.example\nnew@step.example\n', { mode: 0o600 });
const invites = fileInvites(invitesFile, new Set(['step.example']));
const invited = () => invites.list();
const admins = new Set(['admin@step.example']);
const tokens = internalTokens('synthetic-e2e-internal-secret-at-least-32-chars');
const sessionStore = new SessionStore(join(dataRoot, 'gateway-sessions.sqlite'));
const feedbackStore = new FeedbackStore(join(dataRoot, 'gateway-feedback.sqlite'));
const onboarding = new OnboardingStore(dataRoot);
const authenticate: Authenticator = async (header) => {
  const payload = /^Bearer [^.]+.([^.]+).[^.]+$/.exec(header ?? '')?.[1];
  if (!payload) return null;
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  if (claims.sub === 'e2e-admin')
    return { userId: 'g90000000000000000001', email: 'admin@step.example', admin: true };
  if (claims.sub === 'e2e-cross-device')
    return { userId: 'g90000000000000000003', email: 'e2e@step.example', admin: false };
  const audioActor = [
    'e2e-meeting-desktop',
    'e2e-meeting-mobile',
    'e2e-dictation-desktop',
    'e2e-dictation-mobile',
    'e2e-doc-tools-desktop',
    'e2e-doc-tools-mobile',
  ].indexOf(claims.sub);
  if (audioActor >= 0)
    return { userId: `g9000000000000000001${audioActor}`, email: 'e2e@step.example', admin: false };
  // The claims page: each test counts its own claims, so each has its own person.
  const claimActor = ['e2e-claim-by-hand', 'e2e-claim-from-receipt', 'e2e-claim-ocr-busy'].indexOf(
    claims.sub,
  );
  if (claimActor >= 0)
    return { userId: `g9000000000000000006${claimActor}`, email: 'e2e@step.example', admin: false };
  // An agency's Word form (test/e2e/agency-form.spec.ts), one person per check and viewport.
  const formActor = [
    'e2e-agency-form-desktop',
    'e2e-agency-form-mobile',
    'e2e-agency-form-wrong-desktop',
    'e2e-agency-form-wrong-mobile',
  ].indexOf(claims.sub);
  if (formActor >= 0)
    return { userId: `g9000000000000000005${formActor}`, email: 'e2e@step.example', admin: false };
  // Invitation letters to several organizations (test/e2e/invitation-set.spec.ts), one person per check and viewport.
  const invitationActor = [
    'e2e-invitation-desktop',
    'e2e-invitation-mobile',
    'e2e-invitation-later-desktop',
    'e2e-invitation-later-mobile',
    'e2e-invitation-answers-desktop',
    'e2e-invitation-answers-mobile',
  ].indexOf(claims.sub);
  if (invitationActor >= 0)
    return { userId: `g9000000000000000007${invitationActor}`, email: 'e2e@step.example', admin: false };
  // The chat's web panel (test/e2e/browser-panel.spec.ts), one person per viewport.
  const browserActor = ['e2e-browser-desktop', 'e2e-browser-mobile'].indexOf(claims.sub);
  if (browserActor >= 0)
    return { userId: `g9000000000000000004${browserActor}`, email: 'e2e@step.example', admin: false };
  const noteActor = ['mobile-notes', 'other-mobile-notes', 'mobile-import', 'note-manual'].indexOf(
    claims.sub,
  );
  if (noteActor >= 0)
    return { userId: 'g9000000000000000003' + noteActor, email: 'e2e@step.example', admin: false };
  const personaActor = ['e2e-persona-desktop', 'e2e-persona-mobile'].indexOf(claims.sub);
  if (personaActor >= 0)
    return { userId: `g9000000000000000002${personaActor}`, email: 'e2e@step.example', admin: false };
  // A brand-new person each, for the first-time tour (already past setup wizard so tour tests stay isolated).
  const tourActor = /^e2e-tour-([a-z0-9-]{1,40})$/.exec(String(claims.sub))?.[1];
  if (tourActor) {
    const userId = `g9tour-${tourActor}`;
    await onboarding.seeSetup(userId, 1000);
    return { userId, email: 'e2e@step.example', admin: false };
  }
  // A fresh person each for Deep Research (test/e2e/deep-research.spec.ts), past setup and tour, with a full day.
  const researchActor = /^e2e-research-([a-z0-9-]{1,60})$/.exec(String(claims.sub))?.[1];
  if (researchActor) {
    const userId = `g9research-${researchActor}`;
    await onboarding.seeSetup(userId, 1000);
    await onboarding.seeTour(userId, 1000);
    return { userId, email: 'e2e@step.example', admin: false };
  }
  // A fresh person each for their own Skills (test/e2e/staff-skills.spec.ts), past setup and tour.
  const skillsActor = /^e2e-skills-([a-z0-9-]{1,60})$/.exec(String(claims.sub))?.[1];
  if (skillsActor) {
    const userId = `g9skills-${skillsActor}`;
    await onboarding.seeSetup(userId, 1000);
    await onboarding.seeTour(userId, 1000);
    return { userId, email: 'e2e@step.example', admin: false };
  }
  // A fresh person each for "มีอะไรใหม่" (test/e2e/whats-new.spec.ts), past setup and tour, no note seen yet.
  const whatsNewActor = /^e2e-whatsnew-([a-z0-9-]{1,60})$/.exec(String(claims.sub))?.[1];
  if (whatsNewActor) {
    const userId = `g9whatsnew-${whatsNewActor}`;
    await onboarding.seeSetup(userId, 1000);
    await onboarding.seeTour(userId, 1000);
    return { userId, email: 'e2e@step.example', admin: false };
  }
  // A fresh person each for "ย้ายงานจาก STeP Desktop" (test/e2e/desktop-move.spec.ts), past setup and tour.
  const moveActor = /^e2e-move-([a-z0-9-]{1,60})$/.exec(String(claims.sub))?.[1];
  if (moveActor) {
    const userId = `g9move-${moveActor}`;
    await onboarding.seeSetup(userId, 1000);
    await onboarding.seeTour(userId, 1000);
    return { userId, email: 'e2e@step.example', admin: false };
  }
  // A brand-new person each, for the first-time setup wizard (starts with both setup=0 and tour=0).
  const setupActor = /^e2e-setup-([a-z0-9-]{1,40})$/.exec(String(claims.sub))?.[1];
  if (setupActor) return { userId: `g9setup-${setupActor}`, email: 'e2e@step.example', admin: false };
  return claims.sub === E2E_TOKEN_SUB
    ? { userId: 'g90000000000000000002', email: 'e2e@step.example', admin: false }
    : null;
};
// Real admin routes on both gateways, with synthetic provider balances returned entirely in process.
const ledger = new UsageLedger(dataRoot);
await ledger.record({
  at: new Date().toISOString(),
  userId: 'g90000000000000000002',
  email: 'e2e@step.example',
  department: 'synthetic',
  model: 'synthetic',
  upstream: 'synthetic',
  inputTokens: 321,
  outputTokens: 123,
  cachedTokens: 0,
  costUsd: 0.017,
  costSource: 'provider',
  outcome: 'ok',
  feature: 'chat',
  source: 'desktop',
});
// The administrator's own synthetic month, so the admin page shows what the AI was used for. Kept below e2e@'s
// spend and tokens, which the member list test expects first.
for (const [feature, source, toolStep, tools, costUsd] of [
  ['document', 'desktop', false, [], 0.004],
  ['document', 'desktop', true, ['reference'], 0.003],
  ['file', 'web', false, [], 0.002],
  ['chat', 'web', true, ['web_search'], 0.001],
  ['chat', 'web', false, ['web_search'], 0.001],
] as const)
  await ledger.record({
    at: new Date().toISOString(),
    userId: 'g90000000000000000001',
    email: 'admin@step.example',
    department: 'unassigned',
    model: 'synthetic',
    upstream: 'synthetic',
    inputTokens: 6,
    outputTokens: 4,
    cachedTokens: 0,
    costUsd,
    costSource: 'provider',
    outcome: 'ok',
    feature,
    source,
    ...(toolStep ? { toolStep } : {}),
    ...(tools.length ? { tools: [...tools] } : {}),
  });
const openRouterKeyFile = join(dataRoot, 'openrouter-key');
await writeFile(openRouterKeyFile, 'sk-or-v1-synthetic-e2e-organization-key\n', { mode: 0o600 });
const ai = createAiProxy({
  authenticate,
  invited,
  admins,
  internal: tokens,
  key: async () => (await readFile(openRouterKeyFile, 'utf8').catch(() => '')).trim() || undefined,
  openRouterKeyFile,
  managementKey: async () => 'synthetic-management',
  cloudModelFile: join(dataRoot, 'cloud-model'),
  routingFile: join(dataRoot, 'ai-routing.json'),
  teamsFile: join(dataRoot, 'ai-teams.json'),
  budgetFile: join(dataRoot, 'ai-budget.json'),
  providersFile: join(dataRoot, 'ai-providers.json'),
  providerKeysDir: join(dataRoot, 'ai-keys'),
  dnsLookup: async () => [{ address: '93.184.216.34' }],
  ledger,
  config: configFile(join(import.meta.dirname, '../../../deploy/ai-gateway/ai-gateway.example.json')),
  fetch: async (url, init) => {
    const target = String(url);
    if (target.endsWith('/key')) {
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      if (auth.includes('invalid')) return new Response('unauthorized', { status: 401 });
      return Response.json({ data: { usage: 6, limit: 20, limit_remaining: 14 } });
    }
    if (target.endsWith('/credits'))
      return Response.json({ data: { total_credits: 100, total_usage: 25.25 } });
    if (target.includes('opencode.ai/zen/') && target.endsWith('/models'))
      return Response.json({
        data: [
          {
            id: 'deepseek-v4.1-flash',
            name: 'DeepSeek V4.1 Flash 1214',
            modalities: { input: ['text', 'image/png', 'image/jpeg'], output: ['text'] },
            limit: { context: 200000, output: 32000 },
            cost: { text: { input: { price: 0.12 }, output: { price: 0.48 } } },
            api: { 'chat-completions': { base_url: 'https://opencode.ai/inference/openai/v1' } },
          },
          {
            id: 'qwen3.8-omni-flash',
            name: 'Qwen 3.8 Omni Flash',
            modalities: { input: ['text', 'image/png'], output: ['text'] },
            limit: { context: 256000, output: 32000 },
            cost: { text: { input: { price: 0.113 }, output: { price: 0.382 } } },
            api: { 'chat-completions': { base_url: 'https://opencode.ai/inference/openai/v1' } },
          },
          {
            id: 'minimax-m3.1-flash',
            name: 'MiniMax M3.1 Flash',
            modalities: { input: ['text'], output: ['text'] },
            limit: { context: 200000, output: 32000 },
            cost: { text: { input: { price: 0.15 }, output: { price: 0.6 } } },
            api: { 'chat-completions': { base_url: 'https://opencode.ai/inference/openai/v1' } },
          },
        ],
      });
    if (target.endsWith('/chat/completions'))
      return Response.json({
        id: 'gen-synth-test',
        model: 'deepseek-v4.1-flash',
        choices: [{ message: { role: 'assistant', content: 'OK' } }],
        usage: { prompt_tokens: 8, completion_tokens: 1 },
      });
    if (target.endsWith('/models'))
      return Response.json({
        data: [
          {
            id: 'synthetic/synthetic-catalog-model-with-a-long-identifier-for-openrouter-chat',
            name: 'Synthetic Catalog Chat',
            architecture: { input_modalities: ['text'], output_modalities: ['text'] },
            pricing: { prompt: '0.0000001', completion: '0.0000005' },
          },
        ],
      });
    throw new Error('unexpected test provider request');
  },
});
await new Promise<void>((done) => ai.listen(0, '127.0.0.1', done));
const audit = () => {};
const runs = new RunService(manager, audit, { ...DEFAULT_QUOTAS, activeRunsPerUser: 10 });
const research = new ResearchLimits({ perDay: 3, maxRunning: 2 });
runs.setResearchLimits(research);
// Desktop's own privacy gate from the pinned harness, as main.ts loads it.
const privacy = await import('../../../harness/src/modules/privacy/index.js');
const schedules = new ScheduleService({
  dataRoot,
  runs,
  workspace: (actor, id) => manager.get(actor, id),
  privacy: (text) => privacy.evaluatePrivacyGate(text),
  invited: async () => true,
  remember: () => {},
  audit,
  pollMs: 200,
});
await schedules.start();
const profiles = new ProfileStore(dataRoot);
// Every fixed test account has already seen the setup wizard and first-time tour, so they do not cover other checks.
for (const userId of [
  'g90000000000000000001',
  'g90000000000000000002',
  'g90000000000000000003',
  ...[0, 1, 2, 3].map((n) => `g9000000000000000001${n}`),
  'g90000000000000000020',
  'g90000000000000000021',
  ...[0, 1, 2, 3].map((n) => 'g9000000000000000003' + n),
  ...[0, 1].map((n) => 'g9000000000000000004' + n),
  ...[0, 1, 2, 3].map((n) => 'g9000000000000000005' + n),
  ...[0, 1, 2, 3].map((n) => 'g9000000000000000007' + n),
]) {
  await onboarding.seeSetup(userId, 1000);
  await onboarding.seeTour(userId, 1000);
}
// The member page and "online now": synthetic names, and a drawn circle stands in for each Google photo.
const accounts = new QuotaStore(':memory:');
const signedInAt = new Date().toISOString();
accounts.profile('g90000000000000000001', 'admin@step.example', signedInAt, {
  name: 'ผู้ดูแล ทดสอบ',
  picture: 'https://lh3.googleusercontent.com/a/synthetic-admin=s96-c',
});
accounts.profile('g90000000000000000002', 'e2e@step.example', signedInAt, {
  name: 'สมใจ ทดสอบ',
  picture: 'https://lh3.googleusercontent.com/a/synthetic-staff=s96-c',
});
const syntheticPhoto = (hue: number) =>
  'data:image/svg+xml;base64,' +
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="hsl(${hue} 45% 62%)"/><circle cx="48" cy="38" r="17" fill="hsl(${hue} 40% 88%)"/><path d="M14 96c4-22 18-31 34-31s30 9 34 31z" fill="hsl(${hue} 40% 88%)"/></svg>`,
  ).toString('base64');
const memories = new MemoryStore(dataRoot);
const learning = new LearningStore(dataRoot);
// The start page headline: a fixed synthetic batch stands in for the organization's AI.
const greetings = new GreetingService({
  dataRoot,
  memories,
  profiles,
  ai: () => ({ baseUrl: 'http://127.0.0.1:9/v1', model: 'step-chat', publicSearch: false }),
  privacy: (text) => privacy.evaluatePrivacyGate(text),
  audit,
  fetch: async () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              headlines: [
                'วันนี้อยากให้ช่วยเรื่องไหนก่อนดี',
                'มีงานไหนให้ช่วยคิดต่อไหม',
                'พร้อมช่วยร่างเอกสารให้แล้ว',
                'เล่าโจทย์วันนี้ให้ฟังหน่อย',
                'เริ่มงานแรกของวันด้วยกันไหม',
              ],
            }),
          },
        },
      ],
    }),
});
// The organization's Skills from the pinned harness, as in production.
const e2eSkillPublisher = new SkillPublisher({ dataRoot });
createGateway({
  sessions: { store: sessionStore, invited, admins },
  localAi: { model: 'synthetic-local' },
  organizationAi: {
    baseUrl: `http://127.0.0.1:${(ai.address() as AddressInfo).port}/v1`,
    model: 'step-chat',
    adminToken: (who) => tokens.signAdmin(who),
  },
  manager,
  runs,
  research,
  schedules,
  authenticate,
  audit,
  origin: ORIGIN,
  webApps: true,
  skills: skillLibrary(undefined, e2eSkillPublisher),
  skillPublisher: e2eSkillPublisher,
  personalSkills: new PersonalSkillStore(dataRoot),
  skillProposals: new SkillProposalStore(join(dataRoot, 'gateway-skill-proposals.sqlite')),
  // The Skill the AI writes in the browser checks: the task's first words as its title, under every Standard heading.
  skillWriter: new SkillWriter({
    ai: () => ({ baseUrl: 'http://127.0.0.1:9/v1', model: 'synthetic', publicSearch: false }),
    reserve: () => {},
    privacy: (text) => privacy.evaluatePrivacyGate(text),
    fetch: async (_input, init) => {
      const asked = JSON.parse(String(init?.body)).messages[1].content as string;
      const title = /"task":"([^"]+)"/.exec(asked)?.[1] ?? /^# (.+)$/m.exec(asked)?.[1] ?? 'Skill ทดสอบ';
      await new Promise((done) => setTimeout(done, 300));
      const text = [
        '---',
        'name: synthetic-skill',
        'description: ใช้เมื่อต้องทดสอบการร่าง Skill ด้วยข้อมูลสังเคราะห์',
        'standardVersion: 2',
        '---',
        '',
        `# ${title}`,
        ...['Purpose', 'เมื่อควรใช้', 'Inputs', 'Source', 'Workflow', 'Output'].map(
          (heading) => `\n## ${heading}\nเนื้อหาสังเคราะห์ของหัวข้อนี้`,
        ),
        '\n## Authority\nAI ร่างได้ ผู้ใช้ต้องยืนยันก่อนใช้',
        '\n## Handoff\nหัวหน้างานตรวจ',
        '\n## Guardrails\nห้ามส่งแทนผู้ใช้',
      ].join('\n');
      return Response.json({
        choices: [{ finish_reason: 'stop', message: { content: `<skill_md>\n${text}\n</skill_md>` } }],
      });
    },
  }),
  files,
  onboarding,
  adminPolicy: e2ePolicy,
  meetingAudio: new MeetingAudioService({
    dataRoot,
    files,
    // A synthetic transcriber with two of the three models installed, for the admin page's model choice.
    health: async () => ({
      ok: true,
      busy: false,
      model: 'paxa-poopeyasr-50m-int8',
      models: ['paxa-poopeyasr-50m-int8', 'visai-openspeech-beam4'],
    }),
    model: () => e2ePolicy.readSync().asr.model,
    async *transcribe(audio) {
      let size = 0;
      for await (const chunk of audio) size += chunk.length;
      if (size === 0) {
        yield { type: 'error', code: 'AUDIO_TRANSCRIPTION_FAILED' };
        return;
      }
      yield { type: 'done', transcript: '[00:00] ทดสอบบันทึกการประชุม', durationSec: 2, truncated: false };
    },
  }),
  memories,
  memoryTool: new MemoryTool({
    memories,
    dataRoot,
    privacy: (text) => privacy.evaluatePrivacyGate(text),
    defaultOn: true,
  }),
  learning,
  aiNotes: new AiNotes({
    dataRoot,
    ai: () => ({ baseUrl: 'http://127.0.0.1:9/v1', model: 'synthetic' }),
    ocrUrl: 'http://127.0.0.1:9',
    reserve: () => {},
    privacy: (text) => privacy.evaluatePrivacyGate(text),
    fetch: async (input, init) => {
      const url = String(input);
      if (url.includes('/api/ocr'))
        return Response.json({ ok: true, result: { text: 'ระดมไอเดีย Open House' } });
      if (url.includes('/watch?v='))
        return new Response(
          '"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=abcdefghijk","languageCode":"th"}]',
        );
      if (url.includes('/api/timedtext'))
        return Response.json({ events: [{ segs: [{ utf8: 'ตัวอย่างคำบรรยาย' }] }] });
      const prompt = JSON.parse(String(init?.body)).messages[0].content;
      const summary = prompt.includes('ร่างอีเมลพร้อม')
        ? 'สวัสดีทีมงาน'
        : prompt.includes('บทสรุปอ่านสอบ')
          ? 'ประเด็นทบทวน'
          : 'เปิดลงทะเบียน 22 ธ.ค. รับ 80 คน ใช้ QR code เดียวกันบนโปสเตอร์และแบบฟอร์ม';
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                title: 'เตรียมงาน Open House',
                summary,
                tasks: [
                  { name: 'ทำแบบฟอร์มลงทะเบียน', owner: 'มิน', due: '18 ธ.ค.' },
                  { name: 'ส่งโปสเตอร์ให้ทีม', owner: 'นนท์', due: '19 ธ.ค.' },
                ],
              }),
            },
          },
        ],
      });
    },
  }),
  greetings,
  profiles,
  push: new PushService({
    dataRoot,
    audit,
    fetcher: async () => new Response('', { status: 201 }),
  }),
  // Desktop's intake is never called: this one answers as it does, with a reference that says whether an answer
  // was attached, so the browser check can see what was sent.
  feedback: new FeedbackService({
    manager,
    profiles,
    store: feedbackStore,
    privacy: (text) => privacy.evaluatePrivacyGate(text),
    fetcher: async (_url, init) => {
      const sent = JSON.parse(String(init.body));
      return Response.json({ ok: true, id: sent.answer ? 'FB-E2E-ANSWER' : 'FB-E2E-0001' });
    },
  }),
  feedbackStore,
  accounts,
  invites,
  admins,
  presence: new Presence(),
  photos: { get: async (url) => syntheticPhoto(url.includes('admin') ? 28 : 200) },
  knowledge: new KnowledgeService({ dataRoot }),
  // A stub OCR that finds no text, except a file marked OCR-BUSY: that one meets a full queue (the OCR says 503).
  receiptPackets: new ReceiptPacketService({
    dataRoot,
    ocrUrl: 'http://127.0.0.1:9',
    http: async (_url, init) =>
      Buffer.from(init?.body as Uint8Array).includes('OCR-BUSY')
        ? Response.json({ ok: false }, { status: 503 })
        : Response.json({ ok: true, result: { text: '' } }),
  }),
  // No OCR service here: the receipt page says it is not running instead of starting a check.
  receipts: new ReceiptService({
    dataRoot,
    ai: () => ({ baseUrl: 'http://127.0.0.1:9/v1', model: 'synthetic' }),
  }),
}).listen(E2E_GATEWAY_PORT, '127.0.0.1');
