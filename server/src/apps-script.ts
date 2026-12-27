// Google Apps Script on the web, with Desktop's own operations (harness google-extended-operations.ts `appscript.*`):
// the AI writes the code, and the person's own Google account creates the project, pushes files, makes a version and
// deploys it. That is what `clasp push` / `clasp deploy` do (clasp is a wrapper of the same Apps Script API), without a
// clasp login file on the server. Every write still goes through the Gateway's confirmation card (ADR 0002 / SEC-001).
import { googleScriptContentHash } from '../../harness/desktop/electron/google-validation.ts';

export { googleScriptContentHash };

export type ScriptFile = { name: string; type: string; source?: string };

/** The editor and the person's own script list, for links in answers and cards. */
export const scriptEditorUrl = (scriptId: string) =>
  `https://script.google.com/d/${encodeURIComponent(scriptId)}/edit`;
export const APPS_SCRIPT_SETTINGS_URL = 'https://script.google.com/home/usersettings';

/**
 * Desktop's update rule: only the changed or new files are sent; the others stay as they are, `deleteFiles` removes
 * named ones, and the whole project must still have its `appsscript` manifest. Google replaces every file on a
 * content update, so this merge is what keeps the person's other files.
 */
export function mergeScriptContent(
  current: { files?: unknown },
  changed: ScriptFile[],
  deleteFiles: readonly string[],
): { files: Required<ScriptFile>[] } {
  if (!Array.isArray(current.files)) throw new Error('GOOGLE_SERVICE_ERROR');
  const byName = new Map(changed.map((file) => [file.name, { ...file, source: file.source ?? '' }]));
  const files = (current.files as ScriptFile[])
    .filter((file) => !byName.has(file.name) && !deleteFiles.includes(file.name))
    .map(({ name, type, source = '' }) => ({ name, type, source }));
  files.push(...byName.values());
  if (files.length > 500 || !files.some((file) => file.name === 'appsscript' && file.type === 'JSON'))
    throw new Error('INVALID_GOOGLE_INPUT');
  return { files };
}

type Manifest = {
  webapp?: { access?: unknown; executeAs?: unknown };
  executionApi?: { access?: unknown };
  oauthScopes?: unknown;
};

const ACCESS: Record<string, string> = {
  MYSELF: 'เฉพาะคุณ',
  DOMAIN: 'คนในองค์กร (ต้องเข้าสู่ระบบ)',
  ANYONE: 'ทุกคนที่มีบัญชี Google',
  ANYONE_ANONYMOUS: 'ทุกคนบนอินเทอร์เน็ต ไม่ต้องเข้าสู่ระบบ',
};
const EXECUTE_AS: Record<string, string> = {
  USER_DEPLOYING: 'ด้วยสิทธิ์ของคุณ (ผู้ติดตั้ง)',
  USER_ACCESSING: 'ด้วยสิทธิ์ของคนที่เปิดใช้',
};
/** Familiar names for the scopes scripts ask for most; anything else is shown as Google names it. */
const SCOPES: Record<string, string> = {
  spreadsheets: 'อ่านและแก้ Google Sheets ทั้งหมดของคุณ',
  'spreadsheets.currentonly': 'อ่านและแก้ Sheet ที่สคริปต์ผูกอยู่',
  documents: 'อ่านและแก้ Google Docs ทั้งหมดของคุณ',
  'documents.currentonly': 'อ่านและแก้ Doc ที่สคริปต์ผูกอยู่',
  drive: 'อ่าน แก้ และลบไฟล์ทั้งหมดใน Drive ของคุณ',
  'drive.file': 'ไฟล์ Drive ที่สคริปต์สร้างหรือเปิดเท่านั้น',
  'drive.readonly': 'อ่านไฟล์ทั้งหมดใน Drive ของคุณ',
  'gmail.send': 'ส่งอีเมลในนามคุณ',
  'gmail.readonly': 'อ่านอีเมลทั้งหมดของคุณ',
  'gmail.modify': 'อ่าน แก้ และลบอีเมลของคุณ',
  'https://mail.google.com/': 'สิทธิ์เต็มใน Gmail ของคุณ',
  'script.send_mail': 'ส่งอีเมลในนามคุณ',
  calendar: 'อ่านและแก้ปฏิทินของคุณ',
  forms: 'อ่านและแก้ Google Forms ของคุณ',
  'forms.currentonly': 'แก้ Form ที่สคริปต์ผูกอยู่',
  'script.external_request': 'ติดต่อเว็บไซต์ภายนอก',
  'script.scriptapp': 'ตั้งเวลาให้สคริปต์ทำงานเอง (trigger)',
  'script.container.ui': 'แสดงเมนูหรือหน้าต่างใน Sheets/Docs',
  'userinfo.email': 'รู้อีเมลของคุณ',
};
const scopeName = (scope: string) => {
  const short = scope.replace('https://www.googleapis.com/auth/', '');
  return SCOPES[short] ?? SCOPES[scope] ?? short;
};

/** What a manifest lets the script do, in the card's words. Warnings first, so the person sees them before agreeing. */
export function manifestFacts(source: string | undefined): { lines: string[]; warnings: string[] } {
  const lines: string[] = [];
  const warnings: string[] = [];
  if (source === undefined) return { lines, warnings };
  let manifest: Manifest;
  try {
    manifest = JSON.parse(source) as Manifest;
  } catch {
    warnings.push('ไฟล์ appsscript.json อ่านไม่ได้ (JSON ไม่ถูกต้อง) Google จะไม่รับโค้ดนี้');
    return { lines, warnings };
  }
  if (!manifest || typeof manifest !== 'object') return { lines, warnings };
  const web = manifest.webapp;
  if (web && typeof web === 'object') {
    const access = String(web.access ?? 'MYSELF');
    const executeAs = String(web.executeAs ?? 'USER_DEPLOYING');
    lines.push(`เว็บแอป: เปิดให้${ACCESS[access] ?? access} ทำงาน${EXECUTE_AS[executeAs] ?? executeAs}`);
    if (access === 'ANYONE_ANONYMOUS' || access === 'ANYONE')
      warnings.push(
        executeAs === 'USER_DEPLOYING'
          ? '⚠️ คนนอกองค์กรเปิดเว็บแอปนี้ได้ และสคริปต์จะทำงานด้วยสิทธิ์และข้อมูลของคุณ'
          : '⚠️ คนนอกองค์กรเปิดเว็บแอปนี้ได้',
      );
  }
  const api = manifest.executionApi;
  if (api && typeof api === 'object') {
    const access = String(api.access ?? 'MYSELF');
    lines.push(`เรียกผ่าน API ได้โดย: ${ACCESS[access] ?? access}`);
    if (access === 'ANYONE' || access === 'ANYONE_ANONYMOUS')
      warnings.push('⚠️ คนนอกองค์กรเรียกสคริปต์นี้ผ่าน API ได้');
  }
  if (Array.isArray(manifest.oauthScopes) && manifest.oauthScopes.length) {
    const names = [
      ...new Set(
        manifest.oauthScopes
          .filter((s): s is string => typeof s === 'string' && s.length <= 200)
          .map(scopeName),
      ),
    ];
    lines.push(`สคริปต์จะขอสิทธิ์: ${names.slice(0, 12).join(', ')}${names.length > 12 ? ' …' : ''}`);
  }
  return { lines, warnings };
}

const lineCount = (source: unknown) => (typeof source === 'string' ? source.split('\n').length : 0);
const EXT: Record<string, string> = { SERVER_JS: '.gs', HTML: '.html', JSON: '.json' };

/** The card's lines for each Apps Script write, beside the shared label (google-tool.ts). */
export function scriptCardDetails(
  operation: string,
  params: Record<string, unknown> | undefined,
  body: Record<string, unknown> | undefined,
): string[] {
  const details: string[] = [];
  const scriptId = typeof params?.scriptId === 'string' ? params.scriptId : undefined;
  if (operation === 'appscript.projects.create') {
    if (typeof body?.title === 'string') details.push(`ชื่อโปรเจกต์: ${body.title.slice(0, 200)}`);
    details.push(
      typeof body?.parentId === 'string'
        ? `ผูกกับไฟล์: ${body.parentId}`
        : 'โปรเจกต์แยก (ไม่ผูกกับไฟล์ใด) อยู่ใน Drive ของคุณ',
    );
    return details;
  }
  if (scriptId) details.push(`โปรเจกต์: ${scriptEditorUrl(scriptId)}`);
  if (operation === 'appscript.projects.updateContent') {
    const files = Array.isArray(body?.files) ? (body.files as ScriptFile[]) : [];
    const shown = files
      .slice(0, 20)
      .map((f) => `${String(f.name)}${EXT[String(f.type)] ?? ''} (${lineCount(f.source)} บรรทัด)`);
    if (shown.length)
      details.push(`ไฟล์ที่เขียนทับหรือเพิ่ม: ${shown.join(', ')}${files.length > 20 ? ' …' : ''}`);
    const removed = Array.isArray(body?.deleteFiles) ? (body.deleteFiles as unknown[]).map(String) : [];
    if (removed.length) details.push(`ไฟล์ที่ลบ: ${removed.slice(0, 20).join(', ')}`);
    details.push('ไฟล์อื่นในโปรเจกต์คงเดิม ถ้ามีคนแก้โค้ดในโปรเจกต์หลังจาก AI อ่านไป ระบบจะไม่เขียนทับ');
    const manifest = files.find((f) => f.name === 'appsscript' && f.type === 'JSON');
    const facts = manifestFacts(manifest?.source);
    details.unshift(...facts.warnings);
    details.push(...facts.lines);
    return details;
  }
  if (operation === 'appscript.versions.create') {
    details.push('บันทึกโค้ดตอนนี้เป็นเวอร์ชันใหม่ (แก้ไม่ได้ ใช้ย้อนกลับได้ภายหลัง)');
    if (typeof body?.description === 'string') details.push(`คำอธิบาย: ${body.description.slice(0, 200)}`);
    return details;
  }
  if (operation === 'appscript.deployments.create' || operation === 'appscript.deployments.update') {
    if (body?.versionNumber !== undefined) details.push(`ใช้เวอร์ชัน: ${String(body.versionNumber)}`);
    if (typeof params?.deploymentId === 'string')
      details.push(`Deployment เดิม: ${params.deploymentId} (ลิงก์เดิมยังใช้ได้ แต่จะทำงานด้วยเวอร์ชันนี้)`);
    else details.push('สร้าง Deployment ใหม่ (ได้ลิงก์ใหม่)');
    if (typeof body?.description === 'string') details.push(`คำอธิบาย: ${body.description.slice(0, 200)}`);
    return details;
  }
  if (operation === 'appscript.deployments.delete') {
    if (typeof params?.deploymentId === 'string') details.push(`Deployment: ${params.deploymentId}`);
    details.push('ลิงก์และการเรียกใช้ผ่าน Deployment นี้จะหยุดทำงาน ตัวโค้ดและเวอร์ชันยังอยู่');
    return details;
  }
  return details;
}

/** Google's echo of a content update holds every file; the AI gets a receipt, as on Desktop, never source. */
export function updateReceipt(
  scriptId: string,
  body: { files?: ScriptFile[]; deleteFiles?: string[] } | undefined,
  merged: { files: ScriptFile[] },
) {
  return {
    scriptId,
    changedFiles: (body?.files ?? []).map(({ name, type }) => ({ name, type })),
    deletedFiles: [...(body?.deleteFiles ?? [])],
    contentHash: googleScriptContentHash(merged),
    editUrl: scriptEditorUrl(scriptId),
  };
}

/** Google's 403 when the person never turned on "Google Apps Script API" in their own Apps Script settings. */
export const scriptApiOff = (status: number, text: string) =>
  status === 403 && /Apps Script API/i.test(text) && /(not enabled|has not|enable)/i.test(text);

export const APPS_SCRIPT_NOTES: Record<string, string> = {
  GOOGLE_SCRIPT_API_OFF: `บัญชี Google ของผู้ใช้ยังไม่เปิด "Google Apps Script API" ให้ผู้ใช้เปิดเองที่ ${APPS_SCRIPT_SETTINGS_URL} (เปิดครั้งเดียว) แล้วสั่งใหม่ ยังไม่มีอะไรเปลี่ยนใน Google`,
  GOOGLE_SOURCE_CHANGED:
    'โค้ดในโปรเจกต์ถูกแก้หลังจากที่อ่านไป ระบบจึงไม่เขียนทับ ให้อ่านโค้ดล่าสุดด้วย appscript.projects.getContent แล้วทำใหม่จาก contentHash ใหม่ ยังไม่มีอะไรเปลี่ยน',
};

/** The Workspace file that keeps a project's code as it was before an update: Apps Script's own Content shape. */
export function scriptBackupName(scriptId: string, now = Date.now()) {
  const stamp = new Date(now + 7 * 3_600_000)
    .toISOString()
    .slice(0, 16)
    .replace(/[-:]/g, '')
    .replace('T', '-');
  return `apps-script-backup-${scriptId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 10)}-${stamp}.json`;
}
