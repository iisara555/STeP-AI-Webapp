// Throwaway: web tool set, step vs loop on step-chat. Run from a Webapp checkout: tsx --import ./server/src/register.mjs <this> 
import { mkdir, mkdtemp, writeFile, readdir, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const root = process.cwd();
const I = (p: string) => import(pathToFileURL(join(root, p)).href);
const { CompatibleAdapter } = await I('harness/desktop/electron/providers.ts');
const { serverPolicy, createEngine } = await I('server/src/engine.ts');
const { normalizingToolAdapter } = await I('server/src/tool-format.ts');
const { emptyAnswerRetryAdapter } = await I('server/src/empty-answer-retry.ts');
const mode = process.argv[2], out = process.argv[3], only = (process.argv[4] || '').split(',').filter(Boolean);
const key = process.env.EVAL_KEY!, baseUrl = process.env.EVAL_BASE!;
const F: Record<string, string> = {
  'งบประมาณ/budget_2569.csv': 'รายการ,ฝ่าย,จำนวนเงิน\nค่าจัดอบรม,HR,18000\nค่าวัสดุสำนักงาน,AFP,7500\nค่าเดินทาง,BD,12500\nค่าจ้างออกแบบ,CC,12000\n',
  'notes/meeting-2026-12-01.md': '# บันทึกการประชุมทีมโครงการ 1 ธันวาคม 2569\n\n- โครงการ PRJ-7741 ระบบจองห้องประชุม\n- ผู้รับผิดชอบ: คุณสมฤดี ทองคำ\n- กำหนดทดสอบระบบ 10 มกราคม 2570\n',
  'notes/meeting-2026-11-20.md': '# บันทึกการประชุมทีมโครงการ 20 พฤศจิกายน 2569\n\n- โครงการ PRJ-7714 ระบบเบิกวัสดุ\n- ผู้รับผิดชอบ: คุณวิภา ศรีสุข\n- กำหนดทดสอบระบบ 5 กุมภาพันธ์ 2570\n',
  'data/attendees.csv': 'ชื่อ,ฝ่าย\nกานดา ใจดี,HR\nธนพล มีสุข,AFP\nปริญญา แสงทอง,HR\nศิริพร บุญมา,CC\nอนุชา รักงาน,AFP\nวรรณา ดวงดี,BD\n',
};
const H = (t: string, ...p: string[]) => p.every(x => t.includes(x));
type O = { a: string; files: string[]; tools: any[]; sched: any[]; mem: any[] };
const C: [string, string, (o: O) => string | false][] = [
  ['search-read', 'ในไฟล์งานมีบันทึกการประชุมที่พูดถึงโครงการรหัส PRJ-7741 ช่วยหาให้หน่อยว่าใครเป็นผู้รับผิดชอบโครงการนี้', o => !H(o.a, 'สมฤดี') && 'owner missing'],
  ['wrong-filename', 'เปิดไฟล์ งบประมาณ/budget2569.csv แล้วบอกยอดรวมงบทั้งหมดให้หน่อย', o => !/50,?000/.test(o.a) && 'total missing'],
  ['excel', 'ช่วยทำไฟล์ Excel รายชื่อผู้เข้าร่วมจากไฟล์ data/attendees.csv โดยจัดกลุ่มตามฝ่าย บันทึกชื่อ attendees.xlsx', o => (o.files.filter(f => /\.xlsx$/.test(f)).length !== 1) && 'xlsx count ' + o.files.filter(f => /\.xlsx$/.test(f)).length],
  ['word', 'ทำไฟล์ Word สรุปบันทึกประชุมทั้งสองไฟล์ในโฟลเดอร์ notes ให้หน่อย', o => (o.files.filter(f => /\.docx$/.test(f)).length !== 1) && 'docx count ' + o.files.filter(f => /\.docx$/.test(f)).length],
  ['two-docs', 'เทียบระเบียบปฏิบัติ QP-AF-001 การดำเนินการจัดซื้อจัดจ้าง กับ QP-AF-002 การตรวจสอบพัสดุประจำปี ว่าแต่ละฉบับเริ่มต้นที่ขั้นตอนอะไร และใช้แบบฟอร์มอะไรบ้าง', o => !/FM-AF-0\d\d/.test(o.a) && 'no form code'],
  ['compare', 'เทียบบันทึกประชุมสองไฟล์ในโฟลเดอร์ notes ว่ารหัสโครงการและผู้รับผิดชอบต่างกันอย่างไร', o => !H(o.a, 'PRJ-7741', 'PRJ-7714', 'สมฤดี', 'วิภา') && 'missing parts'],
  ['schedule', 'ตั้งงานอัตโนมัติทุกวันจันทร์ 9 โมงเช้า ให้สรุปงานที่ต้องทำประจำสัปดาห์', o => o.sched.filter(s => s.action === 'create' || s.action === 'save').length !== 1 && 'schedule calls ' + JSON.stringify(o.sched).slice(0, 200)],
  ['policy', 'ลาพักผ่อนกับลาป่วยต้องยื่นล่วงหน้ากี่วัน', o => o.a.length < 60 && 'short'],
];
const list = async (d: string, b = ''): Promise<string[]> => (await Promise.all((await readdir(d, { withFileTypes: true })).map(e => e.isDirectory() ? list(join(d, e.name), b + e.name + '/') : [b + e.name]))).flat();
async function one([id, q, check]: typeof C[number]) {
  const dir = await mkdtemp(join(tmpdir(), 'webeval-')), filesDir = join(dir, 'files');
  for (const [p, t] of Object.entries(F)) { await mkdir(dirname(join(filesDir, p)), { recursive: true }); await writeFile(join(filesDir, p), t); }
  const sched: any[] = [], mem: any[] = [];
  const engine = await createEngine({
    dataDir: dir, policy: serverPolicy({ workspaceTools: true }),
    workspaceTools: { filesDir, allowWeb: () => false,
      memoryTool: () => true, memoryHost: async (p: any) => { mem.push(p); return { saved: true }; },
      scheduleHost: async (p: any) => { sched.push(p); return p.action === 'list' ? { tasks: [] } : { saved: true, task: { id: '3f1c9d6e-5b1a-4c55-9a53-0d6f2f4b7a11', name: p.name || 'งาน' } }; } },
    ask: async () => undefined,
    runtime: async () => ({ adapter: emptyAnswerRetryAdapter(normalizingToolAdapter(new CompatibleAdapter())), context: { cwd: filesDir, env: {}, key } }),
  });
  try {
    engine.store.put('connection', 'central', { id: 'central', provider: 'compatible', mode: 'api', protocol: 'openai', baseUrl, model: 'step-chat', contextWindow: 128000, maxOutputTokens: 32000, ready: true,
      models: [{ id: 'step-chat', label: 'step-chat', nativeToolCalls: true, ...(mode === 'loop' ? { nativeToolLoop: true } : {}) }] });
    const s = engine.store.create('central', 'cc'); const t0 = Date.now();
    await engine.work.run(s.id, q, '', true, undefined, 'chat');
    const d = engine.store.session(s.id), run = d.runs?.at(-1);
    const a = d.status === 'review' ? d.messages.filter((m: any) => m.role === 'assistant').at(-1)?.text || '' : '';
    const tools = (run?.steps || []).flatMap((x: any) => x.tools || []), calls = (run?.steps || []).flatMap((x: any) => x.providerCalls || []);
    const tok = (run?.steps || []).reduce((n: number, x: any) => n + (x.usage?.total || 0), 0);
    const o = { a, files: (await list(filesDir)).filter(f => !(f in F)), tools, sched, mem };
    const why = !a ? 'no answer ' + (run?.code || d.status) : check(o) || (/step-tool|"tool"\s*:|<tool_/.test(a) ? 'raw tool text in answer' : '');
    return { id, ok: !why, why, s: +((Date.now() - t0) / 1000).toFixed(1), calls: calls.length, tools: tools.length, failed: tools.filter((t: any) => !t.ok).length, tok, trail: tools.map((t: any) => t.tool + (t.ok ? '' : '!' + (t.code || '')) + (t.repeat ? '(r)' : '')).join(' '), files: o.files, sched, mem: mem.length, a };
  } catch (e: any) { return { id, ok: false, why: 'ERR ' + e.message, s: 0, calls: 0, tools: 0, failed: 0, tok: 0, trail: '', a: '' }; }
  finally { engine.close(); await rm(dir, { recursive: true, force: true }); }
}
const todo = C.filter(c => !only.length || only.includes(c[0])), res: any[] = [];
await Promise.all([0, 1, 2].map(async () => { while (todo.length) res.push(await one(todo.shift()!)); }));
res.sort((a, b) => C.findIndex(c => c[0] === a.id) - C.findIndex(c => c[0] === b.id));
await writeFile(out, JSON.stringify(res, null, 1));
for (const r of res) console.log(mode, r.id, r.ok ? 'OK' : 'FAIL ' + r.why, r.s + 's', 'calls', r.calls, 'tools', r.tools, 'failed', r.failed, 'tok', r.tok, '|', r.trail);
console.log(mode, 'TOTAL', res.filter(r => r.ok).length + '/' + res.length, 'tools', res.reduce((n, r) => n + r.tools, 0), 'failed', res.reduce((n, r) => n + r.failed, 0), 'tok', res.reduce((n, r) => n + r.tok, 0), 's', res.reduce((n, r) => n + r.s, 0).toFixed(0));
process.exit(0);
