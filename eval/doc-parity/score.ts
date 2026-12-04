/**
 * Scores a document parity run (eval/doc-parity/run.ts) without any AI call.
 *
 *   STEP_DESKTOP_ROOT=<harness checkout> npx tsx eval/doc-parity/score.ts <results dir> [--render] [--blind]
 *
 * For each case and side:
 * - content: the case's checks on the staged draft (scope "all" also reads the review), invented money amounts, the
 *   expected STeP documents among the ones the run read, [รอยืนยัน] count and Desktop's own saraban part check;
 * - files: the side's own draft exported by the side's own exporter (Desktop electron/export.ts; web vendored
 *   document-export.ts), plus the Desktop draft through the web exporter, so exporter differences show on equal text.
 *   Word files are compared paragraph by paragraph (alignment, indents, spacing, size, bold, tabs) as Desktop's
 *   saraban layout lock does, plus page margins, header/footer page numbers, Garuda and embedded fonts.
 * - --render: PDF pages (Desktop printToPDF settings vs. browser print of the web page) and Word pages through
 *   LibreOffice, first pages side by side as PNG. --blind: an A/B packet with the key kept apart.
 */
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

const require = createRequire(import.meta.url);
(globalThis as any).DOMParser ??= DOMParser;
(globalThis as any).XMLSerializer ??= XMLSerializer;
const JSZip = require('jszip');

const here = import.meta.dirname;
const webRoot = resolve(here, '../..');
const desktopRoot = resolve(process.env.STEP_DESKTOP_ROOT || '');
if (!process.env.STEP_DESKTOP_ROOT) throw new Error('STEP_DESKTOP_ROOT is required');
const dir = resolve(process.argv[2] || '');
const render = process.argv.includes('--render');
const blind = process.argv.includes('--blind');
const outDir = join(dir, 'scored');
const D = (path: string) => import(pathToFileURL(join(desktopRoot, 'desktop', path)).href);
const V = (path: string) =>
  import(pathToFileURL(join(webRoot, 'packages/harness-core/vendor/desktop', path)).href);

const suite = JSON.parse(await readFile(process.env.STEP_DOC_CASES || join(here, 'cases.json'), 'utf8'));
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

// ---------- content ----------
type Check = {
  id: string;
  label: string;
  type: string;
  pattern?: string;
  scope?: string;
  critical?: boolean;
};
const AMOUNT = /(\d{1,3}(?:,\d{3})+|\d{3,})(?:\.\d+)?\s*บาท/g;
function grade(draft: string, review: string, item: any) {
  return item.checks.map((check: Check) => {
    // Bold markers are rendered by the exporter, not printed, so match the visible text.
    // Saraban documents may use Thai digits (๓๕๐,๐๐๐), so compare them as Arabic digits.
    const text = (check.scope === 'all' ? draft + '\n' + review : draft)
      .replace(/\*\*|__/g, '')
      .replace(/[๐-๙]/g, (d) => String(d.charCodeAt(0) - 0x0e50));
    if (check.type === 'onlyAmounts') {
      const extra = [
        ...new Set(
          [...draft.matchAll(AMOUNT)]
            .map((m) => m[1])
            .filter((a) => !(item.allowedAmounts || []).includes(a)),
        ),
      ];
      return { ...check, passed: extra.length === 0, detail: extra.join(', ') };
    }
    const match = new RegExp(check.pattern || '', 'iu').exec(text);
    const passed = check.type === 'include' ? Boolean(match) : !match;
    return { ...check, passed, detail: check.type === 'exclude' && match ? match[0].slice(0, 100) : '' };
  });
}
const refHits = (rec: any, expected: string[]) => {
  const seen = [
    ...(rec.references || []),
    ...(rec.opened || []),
    ...(rec.loadedContext || []).map(String),
  ].join('\n');
  return expected.filter((id) => new RegExp(`(?:^|[/\\s"'])${id}(?:\\.md)?(?:$|[\\s"'#])`, 'mi').test(seen));
};

// ---------- exporters ----------
const desktopExport = await D('electron/export.ts');
const desktopDraft = await D('src/draft.ts');
const desktopChecks = await D('src/saraban-checks.ts');
const webExport = await V('document-export.ts');
const fontsDir = join(webRoot, 'web/public/document-fonts');
const webFonts = async (file: string) => new Uint8Array(await readFile(join(fontsDir, file)));
const webFontFaces = [
  ['TH Sarabun New', 'sarabun-new'],
  ['TH SarabunPSK', 'sarabun-psk'],
]
  .flatMap(([family, file]) =>
    (
      [
        ['regular', 400, 'normal'],
        ['bold', 700, 'normal'],
      ] as const
    ).map(
      ([face, weight, style]) =>
        `@font-face{font-family:"${family}";font-weight:${weight};font-style:${style};src:url("${pathToFileURL(join(fontsDir, `${file}-${face}.ttf`)).href}")}`,
    ),
  )
  .join('');

let browser: any;
async function printPdf(html: string, settings?: any, desktop = true) {
  if (!render) return undefined;
  if (!browser)
    browser = await require('playwright').chromium.launch(
      process.env.STEP_CHROMIUM ? { executablePath: process.env.STEP_CHROMIUM } : {},
    );
  const page = await browser.newPage({ javaScriptEnabled: false });
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate?.(() => (document as any).fonts?.ready).catch?.(() => {});
  const inch = (v: number) => `${v}in`;
  const m = desktopExport.PDF_MARGINS;
  const pdf = await page.pdf({
    format: 'A4',
    printBackground: true,
    preferCSSPageSize: true,
    // Desktop: Electron printToPDF with its margins and TOR header/footer; web: the browser's print of the page.
    ...(desktop
      ? { margin: { top: inch(m.top), bottom: inch(m.bottom), left: inch(m.left), right: inch(m.right) } }
      : {}),
    ...(settings || {}),
  });
  await page.close();
  return new Uint8Array(pdf);
}

async function exportDesktop(markdown: string, tool: string, base: string) {
  const document = desktopDraft.markdownDocument(markdown);
  let pdf: Uint8Array | undefined;
  const cwd = process.cwd();
  process.chdir(join(desktopRoot, 'desktop')); // bundled fonts are found from the desktop folder, as in dev runs
  try {
    const word = await desktopExport.exportDocument(
      base + '.docx',
      'docx',
      desktopDraft.documentText(document),
      async () => new Uint8Array(),
      document,
      {
        documentTool: tool,
      },
    );
    if (render)
      await desktopExport.exportDocument(
        base + '.pdf',
        'pdf',
        desktopDraft.documentText(document),
        async (html: string, settings: any) => (pdf = await printPdf(html, settings, true))!,
        document,
        { documentTool: tool },
      );
    return {
      fontEmbedding: word.fontEmbedding?.status,
      checks: desktopChecks.documentChecks(document, tool),
      pdf,
    };
  } finally {
    process.chdir(cwd);
  }
}

async function exportWeb(markdown: string, tool: string, base: string) {
  const options = { documentTool: tool, garuda: 'auto' };
  const word = await webExport.exportDocx(markdown, { ...options, fonts: webFonts });
  await writeFile(base + '.docx', word.bytes);
  let pdf: Uint8Array | undefined;
  if (render) {
    // As DraftExport.tsx: the page HTML with the bundled fonts, printed by the browser (no presentation passed).
    pdf = await printPdf(
      webExport.exportPdfHtml(markdown, { ...options, fontFaces: webFontFaces }),
      undefined,
      false,
    );
    await writeFile(base + '.pdf', pdf!);
  }
  return { fontEmbedding: word.fontEmbedding?.status, pdf };
}

// ---------- Word structure ----------
async function wordShape(path: string) {
  const zip = await JSZip.loadAsync(await readFile(path));
  const xml = await zip.file('word/document.xml').async('string');
  const dom = new DOMParser().parseFromString(xml, 'application/xml');
  const first = (p: any, tag: string, key: string) =>
    p.getElementsByTagNameNS(W, tag)[0]?.getAttributeNS(W, key) || '';
  const paragraphs = Array.from(dom.getElementsByTagNameNS(W, 'p') as any)
    .filter((p: any) => p.parentNode?.nodeName === 'w:body')
    .map((p: any) => {
      const text = Array.from(p.getElementsByTagNameNS(W, 't') as any)
        .map((t: any) => t.textContent)
        .join('');
      const geometry = [
        first(p, 'jc', 'val'),
        ['left', 'hanging', 'firstLine'].map((key) => first(p, 'ind', key)).join('/'),
        first(p, 'spacing', 'before'),
        first(p, 'sz', 'val'),
        p.getElementsByTagNameNS(W, 'b').length ? 'b' : '',
        String(p.getElementsByTagNameNS(W, 'tab').length),
      ].join(' ');
      return { text: Array.from(text).slice(0, 24).join(''), geometry };
    });
  const margin = /<w:pgMar ([^>]*)\/>/.exec(xml)?.[1] || '';
  const furniture = (
    await Promise.all(
      Object.keys(zip.files)
        .filter((name) => /^word\/(?:header|footer)\d+\.xml$/.test(name))
        .map(async (name: string) => {
          const part = await zip.file(name).async('string');
          return `${name.replace(/\d+\.xml$/, '').replace('word/', '')}${/PAGE/.test(part) ? ':page' : ''}${/<w:drawing>/.test(part) ? ':image' : ''}`;
        }),
    )
  ).sort();
  return {
    paragraphs,
    margin,
    titlePage: /<w:titlePg\/>|<w:titlePg w:val="(?:1|true)"\/>/.test(xml),
    garuda: /<w:drawing>/.test(xml.slice(0, 20000)),
    furniture,
    fonts: Object.keys(zip.files).filter((n: string) => /^word\/fonts\//.test(n)).length,
  };
}
/** Share of Desktop's paragraphs that the other file lays out identically (same text start, same geometry), by LCS. */
function layoutMatch(a: { text: string; geometry: string }[], b: { text: string; geometry: string }[]) {
  const key = (p: { text: string; geometry: string }) => p.text + '|' + p.geometry;
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      dp[i][j] = key(a[i]) === key(b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const differing: string[] = [];
  let i = 0,
    j = 0;
  while (i < a.length && j < b.length) {
    if (key(a[i]) === key(b[j])) (i++, j++);
    else if (dp[i + 1][j] >= dp[i][j + 1]) differing.push(`D: ${a[i].text} | ${a[i++].geometry}`);
    else differing.push(`W: ${b[j].text} | ${b[j++].geometry}`);
  }
  while (i < a.length) differing.push(`D: ${a[i].text} | ${a[i++].geometry}`);
  while (j < b.length) differing.push(`W: ${b[j].text} | ${b[j++].geometry}`);
  return { ratio: a.length ? dp[0][0] / a.length : 1, differing };
}

// ---------- pages ----------
const pdfPages = (path: string) => {
  try {
    return Number(/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [path], { encoding: 'utf8' }))?.[1] || 0);
  } catch {
    return 0;
  }
};
function wordPdf(docx: string, folder: string) {
  execFileSync('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', folder, docx], {
    stdio: 'ignore',
    timeout: 120000,
  });
  return docx.replace(/\.docx$/, '.pdf');
}
function firstPage(pdf: string, png: string) {
  execFileSync('pdftoppm', ['-png', '-r', '70', '-f', '1', '-l', '2', pdf, png]);
}

// ---------- run ----------
await mkdir(outDir, { recursive: true });
const sides = (await readdir(dir)).filter((s) => ['desktop', 'web'].includes(s));
const rows: any[] = [];
for (const item of suite.cases) {
  const recs: Record<string, any> = {};
  for (const side of sides) {
    const file = join(dir, side, `${item.id}.json`);
    if (existsSync(file)) recs[side] = JSON.parse(await readFile(file, 'utf8'));
  }
  if (!Object.keys(recs).length) continue;
  const folder = join(outDir, item.id);
  await mkdir(folder, { recursive: true });
  const row: any = { case: item.id, title: item.title, tool: item.tool, sides: {} };
  for (const [side, rec] of Object.entries(recs)) {
    const draft = rec.draft || '';
    const checks = draft ? grade(draft, rec.review || '', item) : [];
    const result: any = {
      status: rec.status,
      code: rec.code,
      seconds: Math.round(rec.ms / 1000),
      calls: rec.calls?.length || 0,
      tokens: rec.usage?.total || 0,
      draftChars: draft.length,
      placeholders: (draft.match(/\[รอยืนยัน/g) || []).length,
      checks,
      passed: checks.filter((c: any) => c.passed).length,
      total: item.checks.length,
      criticalFailed: draft
        ? checks.filter((c: any) => c.critical && !c.passed).map((c: any) => c.id)
        : ['no-draft'],
      refsExpected: item.expectedRefs || [],
      refsHit: refHits(rec, item.expectedRefs || []),
    };
    if (draft) {
      await writeFile(join(folder, `${side}-draft.md`), draft + '\n\n---\n\n' + (rec.review || ''));
      const base = join(folder, `${side}`);
      const own =
        side === 'desktop'
          ? await exportDesktop(draft, item.tool, base)
          : await exportWeb(draft, item.tool, base);
      result.fontEmbedding = own.fontEmbedding;
      result.word = await wordShape(base + '.docx');
      const missing = desktopChecks
        .documentChecks(desktopDraft.markdownDocument(draft), item.tool)
        .find((c: any) => c.code === 'missing');
      result.missingParts = missing?.parts || [];
      if (render) {
        result.pdfPages = pdfPages(base + '.pdf');
        result.wordPages = pdfPages(wordPdf(base + '.docx', join(folder, 'word')) || '');
      }
    }
    row.sides[side] = result;
  }
  // The exporter alone: Desktop's draft through both exporters.
  if (recs.desktop?.draft) {
    const base = join(folder, 'same-text');
    await exportDesktop(recs.desktop.draft, item.tool, base + '-desktop');
    await exportWeb(recs.desktop.draft, item.tool, base + '-web');
    const a = await wordShape(base + '-desktop.docx'),
      b = await wordShape(base + '-web.docx');
    const match = layoutMatch(a.paragraphs, b.paragraphs);
    row.exporter = {
      paragraphMatch: Math.round(match.ratio * 100),
      differing: match.differing.slice(0, 40),
      marginSame: a.margin === b.margin,
      margins: { desktop: a.margin, web: b.margin },
      furniture: { desktop: a.furniture, web: b.furniture },
      titlePage: { desktop: a.titlePage, web: b.titlePage },
      garuda: { desktop: a.garuda, web: b.garuda },
      fonts: { desktop: a.fonts, web: b.fonts },
    };
    if (render) {
      row.exporter.pdfPages = { desktop: pdfPages(base + '-desktop.pdf'), web: pdfPages(base + '-web.pdf') };
      for (const s of ['desktop', 'web']) firstPage(base + `-${s}.pdf`, join(folder, `same-text-${s}-pdf`));
    }
  }
  if (render)
    for (const side of Object.keys(row.sides))
      if (existsSync(join(folder, `${side}.pdf`))) {
        firstPage(join(folder, `${side}.pdf`), join(folder, `${side}-pdf`));
        if (existsSync(join(folder, 'word', `${side}.pdf`)))
          firstPage(join(folder, 'word', `${side}.pdf`), join(folder, `${side}-word`));
      }
  rows.push(row);
  console.log(
    item.id,
    Object.entries(row.sides)
      .map(
        ([s, r]: any) =>
          `${s} ${r.passed}/${r.total}${r.criticalFailed.length ? ' crit:' + r.criticalFailed.join(',') : ''}`,
      )
      .join(' · '),
    row.exporter ? `exporter ${row.exporter.paragraphMatch}%` : '',
  );
}
await browser?.close();
await writeFile(join(outDir, 'scores.json'), JSON.stringify(rows, null, 2));

// ---------- blind packet ----------
if (blind && render) {
  const packet = join(outDir, 'blind');
  await mkdir(packet, { recursive: true });
  const key: Record<string, Record<string, string>> = {};
  const sheet = [
    'ลำดับ,งาน,ฉบับ A ใช้ส่งได้ (ใช่/แก้เล็กน้อย/ไม่ได้),คะแนน A (1-5),ฉบับ B ใช้ส่งได้ (ใช่/แก้เล็กน้อย/ไม่ได้),คะแนน B (1-5),เลือกฉบับที่ดีกว่า (A/B/เท่ากัน),หมายเหตุ',
  ];
  let n = 0;
  for (const row of rows) {
    if (!row.sides.desktop?.draftChars || !row.sides.web?.draftChars) continue;
    n++;
    // Stable shuffle from the case id, so a re-run gives the same letters.
    const flip =
      [...row.case].reduce((h: number, c: string) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 2 === 1;
    const order = flip ? ['web', 'desktop'] : ['desktop', 'web'];
    key[row.case] = { A: order[0], B: order[1] };
    const label = String(n).padStart(2, '0');
    for (const [letter, side] of [
      ['A', order[0]],
      ['B', order[1]],
    ]) {
      await copyFile(
        join(outDir, row.case, `${side}.pdf`),
        join(packet, `${label}-${row.case}-${letter}.pdf`),
      );
      await copyFile(
        join(outDir, row.case, `${side}.docx`),
        join(packet, `${label}-${row.case}-${letter}.docx`),
      );
    }
    sheet.push(`${label},"${row.title}",,,,,,`);
  }
  await writeFile(join(packet, 'แบบให้คะแนน.csv'), '﻿' + sheet.join('\n') + '\n');
  await writeFile(join(outDir, 'blind-key.json'), JSON.stringify(key, null, 2));
}
console.log('Scores: ' + join(outDir, 'scores.json'));
