// Explicit, synthetic preview. Never selected automatically for an unconfigured
// deployment and never connected to production Auth, Storage or Gemini.
import type { Host } from './host.ts';
import { ApiError } from './host.ts';
import type {
  Snapshot,
  Conversation,
  ChatMessage,
  Run,
  ReceiptResult,
  Memory,
  MemberProfile,
} from '../../packages/harness-core/src/contracts.ts';
import { normalizeProfile } from '../../packages/harness-core/src/assistant-profile.ts';
const tenant = '10000000-0000-4000-8000-000000000001',
  user = '20000000-0000-4000-8000-000000000001',
  workspace = '30000000-0000-4000-8000-000000000001';
export function demoHost(): Host {
  const draftImages = new Map<string, { session: string; data: string; width: number; height: number }>();
  const draftVersions = new Map<
    string,
    Map<number, { text: string; document?: Conversation['draft_document'] }>
  >();
  const data: Snapshot = {
    ai: {
      provider: 'gemini',
      model: 'synthetic-demo',
      upstream: 'google',
      displayName: 'Google Gemini API · ตัวอย่าง',
      consentId: 'synthetic-demo-consent',
      configured: true,
      textOnly: false,
    },
    user: { id: user, email: 'employee@example.test', name: 'พนักงานตัวอย่าง' },
    tenants: [
      {
        id: tenant,
        name: 'STeP · ตัวอย่าง',
        active: true,
        storage_limit: 800000000,
        member_storage_limit: 25000000,
        monthly_ai_budget_cents: 1000,
        input_cents_per_million: 50,
        output_cents_per_million: 300,
      },
    ],
    memberships: [
      { tenant_id: tenant, user_id: user, role: 'owner', active: true, email: 'employee@example.test' },
    ],
    workspaces: [
      {
        id: workspace,
        tenant_id: tenant,
        created_by: user,
        name: 'งานของฉัน',
        description: 'พื้นที่ตัวอย่างสำหรับทดลองหน้าจอ',
      },
    ],
    sessions: [],
    profiles: [],
    memories: [
      {
        id: crypto.randomUUID(),
        tenant_id: tenant,
        owner_id: user,
        workspace_id: null,
        visibility: 'private',
        title: 'รูปแบบคำตอบ',
        body: 'ตอบเป็นภาษาไทย กระชับ และบอกขั้นตอนถัดไป',
        kind: 'preference',
        confirmed: true,
        origin: 'manual',
        expires_at: null,
        created_at: new Date().toISOString(),
      },
    ],
    documents: [],
    skills: [
      ...[
        'tor-government-writing',
        'thai-official-documents',
        'project-plan',
        'meeting-summary',
        'step-image-prompt',
      ].map((key, index) => ({
        id: 'synthetic-skill-' + index,
        skill_key: key,
        title: [
          'ร่าง TOR ภาครัฐ',
          'เอกสารราชการไทย',
          'ร่างข้อเสนอโครงการ',
          'สรุปการประชุม',
          'เขียน Prompt สร้างภาพ',
        ][index],
        description: [
          'ตัวอย่าง · วางขอบเขตงาน คุณสมบัติ และเกณฑ์ตรวจรับของ TOR ให้คนตรวจต่อ',
          'ตัวอย่าง · จัดหนังสือราชการและบันทึกข้อความตามรูปแบบสารบรรณ',
          'ตัวอย่าง · เรียงวัตถุประสงค์ กิจกรรม งบประมาณ และตัวชี้วัดของโครงการ',
          'ตัวอย่าง · สรุปมติ ผู้รับผิดชอบ และกำหนดส่งจากบันทึกการประชุม',
          'ตัวอย่าง · เตรียม Prompt ภาพตามสี STeP โดยไม่วาดโลโก้',
        ][index],
        instructions: 'คำแนะนำตัวอย่างเท่านั้น ไม่ใช่เอกสารองค์กร',
        metadata: {
          owner: 'common',
          stage: 'pilot',
          triggers: ['ตัวอย่าง'],
          scope: { allow: ['ร่างเพื่อให้คนตรวจ'] },
          support_source_keys: [],
        },
        source_version: 'demo',
      })),
      {
        id: 'sample-skill',
        skill_key: 'document-outline',
        title: 'เริ่มร่างเอกสาร',
        description: 'จัดโครงร่างและรายการข้อมูลที่ต้องเติม เพื่อเริ่มเขียนได้เร็วขึ้น',
        instructions: '',
        metadata: {},
        source_version: 'demo',
      },
      {
        id: 'sample-receipt',
        skill_key: 'receipt-audit',
        title: 'ตรวจใบเสร็จ AFP',
        description: 'ดูประเภทใบเสร็จ ข้อมูลที่ยังขาด และสิ่งที่ต้องทำต่อ',
        instructions: '',
        metadata: {},
        source_version: 'demo',
      },
    ],
  };
  const messages: Record<string, ChatMessage[]> = {},
    runs: Record<string, Run> = {},
    runMessages: Record<string, string> = {},
    files: Record<string, Blob> = {},
    reviews: Record<string, ReceiptResult> = {};
  let google = 'not_connected';
  let demoImagesUsed = 1;
  // Valid 4x4 gold-on-dark synthetic PNG for offline preview and E2E tests.
  const syntheticPngB64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAE0lEQVR4nGP4z8CAFWBifMRAEQEAP8gECfQ3l9MAAAAASUVORK5CYII=';
  const resolveFileBlob = (path: string) => {
    if (files[path]) return files[path];
    const slash = path.indexOf('/');
    if (slash >= 0) {
      let decodedName = '';
      try {
        decodedName = decodeURIComponent(path.slice(slash + 1));
      } catch {
        decodedName = path.slice(slash + 1);
      }
      const doc = data.documents.find((d) => d.name === decodedName && d.object_path);
      if (doc?.object_path && files[doc.object_path]) return files[doc.object_path];
    }
    return undefined;
  };
  return {
    demo: true,
    async signIn() {},
    async signOut() {},
    async upload(path, file) {
      files[path] = file;
    },
    async download(path) {
      const found = resolveFileBlob(path);
      if (!found) throw new ApiError('ACCESS_DENIED');
      return found;
    },
    async call<T>(action: string, p: Record<string, unknown> = {}): Promise<T> {
      const result = await (async () => {
        switch (action) {
          case 'snapshot':
            return { ...structuredClone(data), documents: data.documents.filter((d) => !d.derived_from) };
          case 'workspace.create': {
            const row = {
              id: crypto.randomUUID(),
              tenant_id: tenant,
              created_by: user,
              name: String(p.name),
              description: String(p.description || ''),
            };
            data.workspaces.unshift(row);
            return row;
          }
          case 'workspace.share':
            return { ok: true };
          case 'workspace.members':
            return [];
          case 'session.create': {
            const row = {
              id: crypto.randomUUID(),
              tenant_id: tenant,
              owner_id: user,
              workspace_id: p.workspace as string | null,
              visibility: p.visibility as 'private' | 'workspace',
              title: String(p.title || 'เริ่มงานใหม่'),
              draft: '',
              version: 1,
              created_at: new Date().toISOString(),
            };
            data.sessions.unshift(row);
            messages[row.id] = [];
            return row;
          }
          case 'skill.read': {
            const s = data.skills.find((s) => s.skill_key === p.key);
            if (!s) throw new ApiError('ACCESS_DENIED');
            return structuredClone(s);
          }
          case 'session.search': {
            const query = String(p.query).toLowerCase();
            return data.sessions
              .filter((s) =>
                (s.title + ' ' + s.draft + ' ' + (messages[s.id] || []).map((m) => m.body).join(' '))
                  .toLowerCase()
                  .includes(query),
              )
              .slice(0, 50);
          }
          case 'session.read':
            return {
              session: data.sessions.find((s) => s.id === p.id),
              messages: messages[String(p.id)] || [],
              runs: Object.values(runs).filter((r) => r.session_id === p.id),
            };
          case 'session.delete': {
            data.sessions = data.sessions.filter((s) => s.id !== p.id);
            draftVersions.delete(String(p.id));
            for (const [key, image] of draftImages) if (image.session === p.id) draftImages.delete(key);
            return { ok: true };
          }
          case 'session.draft': {
            const row = data.sessions.find((s) => s.id === p.id);
            if (!row) throw new ApiError('ACCESS_DENIED');
            if (row.version !== p.version) throw new ApiError('VERSION_CONFLICT');
            const versions = draftVersions.get(row.id) ?? new Map();
            versions.set(row.version - 1, { text: row.draft, document: row.draft_document });
            draftVersions.set(row.id, versions);
            row.draft_versions = [
              { revision: row.version - 1, at: new Date().toISOString() },
              ...(row.draft_versions ?? []),
            ];
            row.draft = String(p.draft);
            row.draft_document = p.document as Conversation['draft_document'];
            row.version++;
            return { ...row };
          }
          case 'session.draftVersion': {
            const value = draftVersions.get(String(p.id))?.get(Number(p.revision));
            if (!value) throw new ApiError('VERSION_NOT_FOUND');
            return value;
          }
          case 'session.addDraftImage': {
            if (!data.sessions.some((s) => s.id === p.id)) throw new ApiError('ACCESS_DENIED');
            const assetId = crypto.randomUUID();
            draftImages.set(assetId, {
              session: String(p.id),
              data: String(p.data),
              width: Number(p.width),
              height: Number(p.height),
            });
            return { assetId, widthCm: 12, alt: '' };
          }
          case 'session.draftImage': {
            const image = draftImages.get(String(p.assetId));
            if (!image || image.session !== p.id) throw new ApiError('DOCUMENT_IMAGE_NOT_FOUND');
            return image;
          }
          case 'context.plan':
            return {
              provider: 'Google Gemini API · ตัวอย่าง',
              providerConsent: 'synthetic-demo-consent',
              documents: data.documents.filter((d) => (p.documentIds as string[]).includes(d.id)),
              memories: p.useMemory
                ? data.memories
                    .filter((m) => !m.expires_at || Date.parse(m.expires_at) > Date.now())
                    .map((m) => ({ id: m.id, title: m.title }))
                : [],
              google: /ประชุม|ปฏิทิน/.test(String(p.message)),
              profile: Boolean(data.profiles?.some((x) => x.tenant_id === tenant)),
            };
          case 'profile.save': {
            const row: MemberProfile = {
              ...normalizeProfile(p as Partial<MemberProfile>),
              tenant_id: tenant,
              user_id: user,
            };
            data.profiles = [row, ...(data.profiles || []).filter((x) => x.tenant_id !== tenant)];
            return row;
          }
          case 'run.start': {
            if (p.providerConsent !== data.ai?.consentId) throw new ApiError('AI_PROVIDER_CHANGED');
            const session = data.sessions.find((s) => s.id === p.session);
            if (session) {
              if (session.title === 'เริ่มงานใหม่') session.title = String(p.message).slice(0, 100);
              messages[session.id].push({
                id: crypto.randomUUID(),
                role: 'user',
                body: String(p.message),
                sources: [],
                created_at: new Date().toISOString(),
              });
            }
            const row: Run = {
              id: crypto.randomUUID(),
              tenant_id: tenant,
              actor_id: user,
              session_id: (p.session as string) || null,
              document_id: (p.document as string) || null,
              kind: p.kind as Run['kind'],
              status: 'queued',
              error_code: null,
              partial: '',
              result: null,
              created_at: new Date().toISOString(),
              document_tool: (p.documentTool as string) || null,
            };
            runs[row.id] = row;
            runMessages[row.id] = String(p.message ?? '');
            return { ...row };
          }
          case 'run.read': {
            const row = runs[String(p.id)];
            if (!row) throw new ApiError('ACCESS_DENIED');
            if (row.status === 'queued' && Date.now() - Date.parse(row.created_at) > 1000) {
              row.status = 'completed';
              const askedText = runMessages[row.id] || '';
              let generatedReply = '';
              if (
                row.kind === 'chat' &&
                !row.document_tool &&
                /สร้างภาพ|วาดภาพ|generate image/i.test(askedText)
              ) {
                const fileName = 'generated-chat-demo.png';
                const bin = Uint8Array.from(atob(syntheticPngB64), (ch) => ch.charCodeAt(0));
                const blob = new Blob([bin], { type: 'image/png' });
                const objPath = `${workspace}/${fileName}`;
                files[objPath] = blob;
                if (!data.documents.some((d) => d.object_path === objPath)) {
                  const session = data.sessions.find((s) => s.id === row.session_id);
                  data.documents.unshift({
                    id: crypto.randomUUID(),
                    tenant_id: tenant,
                    owner_id: user,
                    workspace_id: session?.workspace_id ?? null,
                    visibility: 'private',
                    name: fileName,
                    mime: 'image/png',
                    bytes: blob.size,
                    derived_from: null,
                    source_kind: 'upload',
                    drive_file_id: null,
                    object_path: objPath,
                    status: 'ready',
                    extracted_text: '',
                    error_code: null,
                    created_at: new Date().toISOString(),
                  });
                }
                generatedReply = `นี่คือภาพตัวอย่างที่สร้างให้ครับ\n\n![ภาพตัวอย่างจาก AI](step-file://${fileName})`;
              }
              // Document tools answer in Desktop's two blocks: the editable draft and the review kept beside it.
              const text = row.document_tool
                ? `<document_draft>
# ขอบเขตของงาน (ตัวอย่าง)

## ๑. ความเป็นมา
ร่างเพื่อพิจารณา: ข้อความสังเคราะห์สำหรับตรวจหน้าจอ

## ๒. งบประมาณ
[รอยืนยัน: งบประมาณที่มีหลักฐาน]
</document_draft>
<document_review>
ผลตรวจตัวอย่าง: ใช้แม่แบบทำงาน ๑๖ หัวข้อ ยังต้องยืนยันงบประมาณและหน่วยงานเจ้าของเรื่อง
</document_review>`
                : generatedReply ||
                  'นี่คือคำตอบตัวอย่างสำหรับตรวจหน้าจอครับ\n\nระบบจริงจะอ่านเฉพาะเอกสารและความจำที่คุณอนุญาต พร้อมแสดงแหล่งอ้างอิงเมื่อใช้ข้อมูลองค์กร\n\nขั้นตอนถัดไป: เชื่อมต่อบริการและนำเข้าเอกสาร STeP ก่อนเปิดให้พนักงานใช้งานจริง';
              if (row.kind === 'chat') {
                row.result = { text, sources: [] };
                messages[row.session_id!].push({
                  id: crypto.randomUUID(),
                  role: 'assistant',
                  body: text,
                  sources: [],
                  created_at: new Date().toISOString(),
                });
              } else if (row.kind === 'receipt') {
                const receipt: ReceiptResult = {
                  document_type: 'general_receipt',
                  complete: 'uncertain',
                  signature: 'uncertain',
                  checks: [
                    { field: 'วันที่', status: 'found', value: 'ข้อมูลตัวอย่าง', evidence: null },
                    { field: 'ลายเซ็นผู้รับเงิน', status: 'uncertain', value: null, evidence: null },
                  ],
                  next_steps: [
                    'ตรวจวันที่และยอดเงินกับต้นฉบับ',
                    'ให้ผู้รับเงินลงลายเซ็น หากเอกสารและระเบียบกำหนด',
                  ],
                  warnings: ['เป็นข้อมูลตัวอย่าง ไม่ได้อ่านภาพจริง'],
                };
                row.result = { receipt, provenance: 'EXTRACTED_UNVERIFIED' };
              } else row.result = { text: 'ตัวอย่างการอ่านข้อความและค้นเอกสาร' };
            }
            return { ...row };
          }
          case 'run.cancel': {
            const row = runs[String(p.id)];
            if (row) row.status = 'cancelled';
            return { ok: true };
          }
          case 'receipt.history':
            return Object.values(runs).filter((r) => r.kind === 'receipt');
          case 'receipt.review':
            reviews[String(p.id)] = structuredClone(p.result as ReceiptResult);
            return { ok: true };
          case 'receipt.read-review':
            return reviews[String(p.id)]
              ? { review: reviews[String(p.id)], reviewed_at: new Date().toISOString() }
              : null;
          case 'memory.save': {
            const existing = data.memories.find((m) => m.id === p.id);
            const kind = (p.kind as Memory['kind']) || 'preference';
            const expires_at = Number(p.ttlDays)
              ? new Date(Date.now() + Number(p.ttlDays) * 86_400_000).toISOString()
              : null;
            if (existing) {
              existing.title = String(p.title);
              existing.body = String(p.body);
              existing.kind = kind;
              if (p.ttlDays !== undefined) existing.expires_at = expires_at;
              return { ...existing };
            }
            const row = {
              id: crypto.randomUUID(),
              tenant_id: tenant,
              owner_id: user,
              workspace_id: p.workspace as string | null,
              visibility: p.visibility as 'private' | 'workspace',
              title: String(p.title),
              body: String(p.body),
              kind,
              confirmed: true,
              origin: p.origin === 'chat' ? 'chat' : 'manual',
              expires_at,
              created_at: new Date().toISOString(),
            };
            data.memories.unshift(row);
            return row;
          }
          case 'memory.delete':
            data.memories = data.memories.filter((m) => m.id !== p.id);
            return { ok: true };
          case 'document.create': {
            const id = crypto.randomUUID();
            const row = {
              id,
              tenant_id: tenant,
              owner_id: user,
              workspace_id: p.workspace as string | null,
              visibility: p.visibility as 'private' | 'workspace',
              name: String(p.name),
              mime: String(p.mime),
              bytes: Number(p.bytes),
              derived_from: (p.parent as string | null) || null,
              source_kind: 'upload' as const,
              drive_file_id: null,
              object_path: tenant + '/' + user + '/' + id,
              status: 'uploading' as const,
              error_code: null,
              created_at: new Date().toISOString(),
            };
            data.documents.unshift(row);
            return row;
          }
          case 'document.commit': {
            const row = data.documents.find((d) => d.id === p.id);
            if (row) {
              row.status = 'ready';
              row.extracted_text = String(p.text);
            }
            return row;
          }
          case 'document.delete':
            data.documents = data.documents.filter((d) => d.id !== p.id);
            return { ok: true };
          case 'document.preview': {
            const rawId = String(p.id ?? '');
            let decodedTail = rawId;
            const slash = rawId.indexOf('/');
            if (slash >= 0) {
              try {
                decodedTail = decodeURIComponent(rawId.slice(slash + 1));
              } catch {
                decodedTail = rawId.slice(slash + 1);
              }
            }
            const doc =
              data.documents.find(
                (d) => d.object_path === rawId || d.id === rawId || d.name === decodedTail,
              ) ?? null;
            const blob = resolveFileBlob(rawId) ?? (doc?.object_path ? files[doc.object_path] : undefined);
            const name = (doc?.name || decodedTail || '').toLowerCase();
            if (!blob) throw new ApiError('PREVIEW_UNSUPPORTED');
            if (/\.(png|jpe?g|webp)$/.test(name)) {
              const bytes = new Uint8Array(await blob.arrayBuffer());
              let bin = '';
              for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
              const mime =
                blob.type ||
                (name.endsWith('.png') ? 'image/png' : name.endsWith('.webp') ? 'image/webp' : 'image/jpeg');
              return { kind: 'image', url: `data:${mime};base64,${btoa(bin)}` };
            }
            if (/\.(txt|md|csv)$/.test(name)) {
              return {
                kind: 'text',
                text: await blob.text(),
                markdown: name.endsWith('.md'),
                truncated: false,
              };
            }
            throw new ApiError('PREVIEW_UNSUPPORTED');
          }
          case 'google.state':
            return {
              status: google,
              services: google === 'not_connected' ? [] : ['calendar-read', 'drive-selected'],
            };
          case 'google.control':
            google = p.state === 'disconnect' ? 'not_connected' : String(p.state);
            return { ok: true };
          case 'google.connect':
            google = 'ready';
            return { url: location.href };
          case 'usage':
            return {
              runs: Object.values(runs).map((r) => ({
                ...r,
                input_tokens: 0,
                output_tokens: 0,
                reserved_cents: 0,
              })),
              visibleBytes: data.documents.reduce((n, d) => n + d.bytes, 0),
              aiConfigured: true,
              model: 'Gemini · ตัวอย่าง',
            };
          case 'admin.openrouter.status':
            return { configured: true, dailyLimit: 40, minuteLimit: 5 };
          case 'admin.openrouter.models':
            return { models: [{ id: 'synthetic/example:free', name: 'โมเดลจำลอง (free)' }] };
          case 'admin.openrouter.test':
            if (!p.consent || p.model !== 'synthetic/example:free') throw new ApiError('INVALID_REQUEST');
            return {
              model: 'synthetic/example:free',
              text: 'คำตอบจำลองสำหรับทดลองหน้าจอ OpenRouter เท่านั้น',
              inputTokens: 20,
              outputTokens: 15,
              elapsedMs: 100,
              cost: 0,
              truncated: false,
            };
          // Cloud Workspace's usage and member pages, with made-up numbers.
          case 'cloud.usage':
            return {
              files: { usedBytes: 940_000, limitBytes: 1_073_741_824, fileLimitBytes: 26_214_400 },
              runs: { today: 11, perDay: 300, active: 0, activeLimit: 2 },
              workspaces: { count: 2, limit: 10 },
            };
          case 'cloud.presence':
            return { ok: true };
          // Made-up people with the app open; their faces are the bundled drawings, never a real photo.
          case 'cloud.online':
            return {
              people: [
                { id: 'g1', email: 'demo@step.example', you: true, name: 'ผู้ทดลอง', avatar: 'avatar-03' },
                {
                  id: 'g2',
                  email: 'staff@step.example',
                  you: false,
                  name: 'สมใจ ตัวอย่าง',
                  avatar: 'avatar-07',
                },
                { id: 'g3', email: 'finance@step.example', you: false, name: 'เอกชัย ตัวอย่าง' },
              ],
            };
          case 'cloud.photo':
            throw new ApiError('NOT_FOUND');
          case 'cloud.members':
            return {
              recentDays: 30,
              editable: true,
              members: [
                {
                  id: 'g1',
                  name: 'ผู้ทดลอง',
                  avatar: 'avatar-03',
                  email: 'demo@step.example',
                  admin: true,
                  you: true,
                  lastSeen: new Date().toISOString(),
                  runsRecent: 42,
                  files: { usedBytes: 940_000, limitBytes: 1_073_741_824, fileLimitBytes: 26_214_400 },
                  runs: { today: 11, perDay: 300, active: 0, activeLimit: 2 },
                  workspaces: { count: 2, limit: 10 },
                },
                {
                  id: 'g2',
                  name: 'สมใจ ตัวอย่าง',
                  avatar: 'avatar-07',
                  email: 'staff@step.example',
                  admin: false,
                  you: false,
                  lastSeen: new Date().toISOString(),
                  runsRecent: 9,
                  runs: { today: 3, perDay: 300, active: 0, activeLimit: 2 },
                },
                { email: 'new@step.example', admin: false, you: false },
              ],
            };
          case 'cloud.health':
            return {
              uptimeSeconds: 3 * 86_400 + 4 * 3600,
              runtimes: { running: 1, starting: 0, failed: 0, max: 4, busy: 0 },
              runs: {
                active: 0,
                today: { started: 18, done: 16, failed: 2, cancelled: 0 },
                failuresByCode: { QUOTA_DAILY_RUNS: 1, RUNTIME_CAPACITY: 1 },
              },
              people: { invited: 5, signedIn: 3, activeToday: 2 },
              system: {
                disk: { freeBytes: 820 * 1_073_741_824, totalBytes: 914 * 1_073_741_824 },
                ai: { reachable: true, ms: 24, model: 'demo-model' },
                ocr: { reachable: true, ms: 9 },
              },
            };
          case 'cloud.invite':
          case 'cloud.uninvite':
            return { ok: true };
          case 'onboarding.state':
            return { tour: null };
          case 'onboarding.seen':
            return { tour: Number(p.tour ?? 1) };
          case 'onboarding.setup.state':
            return { setup: null };
          case 'onboarding.setup.seen':
            return { setup: Number(p.setup ?? 1) };
          case 'images.models':
            return {
              enabled: true,
              models: [{ id: 'step-image', name: 'Google Nano Banana 3 · ตัวอย่าง' }],
              quota: { used: demoImagesUsed, limit: 20 },
            };
          case 'images.generate': {
            const prompt = String(p.prompt ?? '').trim();
            if (!prompt) throw new ApiError('INVALID_INPUT');
            demoImagesUsed += 1;
            const fileName = `generated-image-demo-${demoImagesUsed}.png`;
            const bin = Uint8Array.from(atob(syntheticPngB64), (ch) => ch.charCodeAt(0));
            const blob = new Blob([bin], { type: 'image/png' });
            const objPath = `${typeof p.workspaceId === 'string' && p.workspaceId ? p.workspaceId : workspace}/${fileName}`;
            files[objPath] = blob;
            data.documents.unshift({
              id: crypto.randomUUID(),
              tenant_id: tenant,
              owner_id: user,
              workspace_id: typeof p.workspaceId === 'string' && p.workspaceId ? p.workspaceId : null,
              visibility: 'private',
              name: fileName,
              mime: 'image/png',
              bytes: blob.size,
              derived_from: null,
              source_kind: 'upload',
              drive_file_id: null,
              object_path: objPath,
              status: 'ready',
              extracted_text: '',
              error_code: null,
              created_at: new Date().toISOString(),
            });
            return {
              model: typeof p.model === 'string' && p.model ? p.model : 'step-image',
              mime: 'image/png',
              bytes: bin.length,
              dataUrl: `data:image/png;base64,${syntheticPngB64}`,
              fileName,
            };
          }
          case 'admin.members':
            return { members: data.memberships, invites: [] };
          case 'admin.invite':
            return { ok: true };
          case 'admin.ai':
            data.tenants[0].monthly_ai_budget_cents = Number(p.budgetCents);
            return { ok: true };
          default:
            throw new ApiError('DEMO_UNAVAILABLE');
        }
      })();
      return structuredClone(result) as T;
    },
  };
}
