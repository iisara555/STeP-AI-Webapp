// Word, PDF and PowerPoint files the AI makes in a Workspace (doc_create, slides_create). Word and PDF come from the
// pinned Desktop exporter (harness/desktop/electron/export.ts), so a file made from chat has the same saraban layout,
// Thai line breaking and embedded fonts as a draft exported on Desktop. The PDF is printed by the browser sidecar
// with JavaScript and the network off, as Desktop prints it in a window with JavaScript off. PowerPoint is the
// pinned sheet worker's slides_create, the same as Desktop's. Nothing here decides what the file says: the AI's
// Markdown or slide spec is the content, and the file is a draft for a person to check.
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import {
  documentImageIds,
  documentMarkdown,
  documentText,
  draftReviewItems,
  markdownDocument,
  validateDocument,
} from '../../harness/desktop/src/draft.ts';
import { resolvePresentation } from '../../harness/desktop/src/document-presentation.ts';
import { LOOP_TOOLS } from '../../harness/desktop/src/tools.ts';
import { DOCUMENT_TOOLS } from './workspace/contract.ts';

const HARNESS_DESKTOP = resolve(import.meta.dirname, '../../harness/desktop');
const SHEET_WORKER = join(HARNESS_DESKTOP, 'electron/sheet-worker.cjs');
/** Bytes a made file may have before it is saved; a Word file with embedded Thai fonts is about 1 MB. */
export const MAX_OFFICE_FILE_BYTES = 20_000_000;
const MAX_MARKDOWN = 200_000;

export type DocFormat = 'docx' | 'pdf';
export type PdfPageSettings = {
  displayHeaderFooter: boolean;
  headerTemplate: string;
  footerTemplate: string;
};
/** Prints one page of HTML to PDF bytes; the browser sidecar's /pdf in production. */
export type PrintPdf = (html: string, settings?: PdfPageSettings) => Promise<Uint8Array>;

/**
 * The exporter finds the pinned Thai fonts through Electron's resourcesPath. On the server that is the Harness
 * assets folder (as gateway/receipt-packets.ts sets it); a runtime started elsewhere never guesses another folder.
 */
function useHarnessFonts() {
  const proc = process as NodeJS.Process & { resourcesPath?: string };
  if (proc.resourcesPath) return;
  const assets = join(HARNESS_DESKTOP, 'assets');
  if (existsSync(join(assets, 'document-fonts', 'manifest.json'))) proc.resourcesPath = assets;
}

export const documentToolOf = (value: unknown) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !(DOCUMENT_TOOLS as readonly string[]).includes(value))
    throw new Error('INVALID_INPUT');
  return value;
};

/**
 * A Word or PDF file from Markdown. Blanks such as [รอยืนยัน] make it a draft: a "ร่าง" header and a closing list of
 * what is still to be checked, as Desktop's export does. Pictures are not carried: the web Workspace has no draft
 * assets for doc_create, so an image reference is refused rather than dropped silently.
 */
export async function createDocFile(input: {
  format: DocFormat;
  markdown: string;
  documentTool?: string;
  printPdf?: PrintPdf;
}) {
  const markdown = input.markdown;
  if (!markdown.trim() || markdown.length > MAX_MARKDOWN || markdown.includes('\0'))
    throw new Error('INVALID_INPUT');
  if (input.format === 'pdf' && !input.printPdf) throw new Error('PDF_UNAVAILABLE');
  const document = validateDocument(markdownDocument(markdown));
  if (documentImageIds(document).length) throw new Error('UNSUPPORTED_EXPORT_ELEMENT');
  if (!documentText(document).trim()) throw new Error('INVALID_INPUT');
  useHarnessFonts();
  const { exportDocument } = await import('../../harness/desktop/electron/export.ts');
  const notice = draftReviewItems(markdown);
  const folder = await mkdtemp(join(tmpdir(), 'step-office-'));
  try {
    const path = join(folder, `file.${input.format}`);
    const result = await exportDocument(
      path,
      input.format,
      markdown,
      async (html, settings) => {
        const bytes = await input.printPdf!(html, settings);
        if (bytes.length > MAX_OFFICE_FILE_BYTES) throw new Error('TOOL_OUTPUT_LIMIT');
        return bytes;
      },
      document,
      {
        ...(input.documentTool ? { documentTool: input.documentTool } : {}),
        ...(notice.length ? { draftNotice: notice } : {}),
      },
    );
    const bytes = await readFile(path);
    if (bytes.length > MAX_OFFICE_FILE_BYTES) throw new Error('TOOL_OUTPUT_LIMIT');
    const check = await verifyDocFile(input.format, bytes, document);
    const embedding = (result as { fontEmbedding?: { status?: string } } | undefined)?.fontEmbedding;
    return {
      bytes,
      ...check,
      ...(notice.length ? { blanks: notice.reduce((sum, item) => sum + item.count, 0) } : {}),
      ...(embedding?.status ? { fonts: embedding.status } : {}),
    };
  } finally {
    await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * A draft laid into the agency's own Word form (workspace/agency-form.ts), as Desktop exports a task with a form: the
 * form keeps its fonts, margins, tables, header and footer. The fonts are embedded by the web, which keeps them.
 */
export async function createFormFile(input: {
  template: Buffer;
  documentTool: string;
  markdown: string;
  document?: unknown;
  thaiBreaks: boolean;
}) {
  const document = validateDocument(input.document ?? markdownDocument(input.markdown));
  if (!documentText(document).trim()) throw new Error('INVALID_INPUT');
  const { exportDocument } = await import('../../harness/desktop/electron/export.ts');
  const notice = draftReviewItems(documentMarkdown(document));
  const folder = await mkdtemp(join(tmpdir(), 'step-form-'));
  try {
    const path = join(folder, 'file.docx');
    await exportDocument(
      path,
      'docx',
      input.markdown,
      async () => {
        throw new Error('PDF_UNAVAILABLE');
      },
      document,
      {
        documentTool: input.documentTool,
        template: input.template,
        presentation: resolvePresentation(
          { thaiBreaks: input.thaiBreaks, embedFonts: false },
          input.documentTool,
        ),
        ...(notice.length ? { draftNotice: notice } : {}),
      },
    );
    const bytes = await readFile(path);
    if (bytes.length > MAX_OFFICE_FILE_BYTES) throw new Error('TOOL_OUTPUT_LIMIT');
    await verifyDocFile('docx', bytes, document);
    return { bytes, blanks: notice.reduce((sum, item) => sum + item.count, 0) };
  } finally {
    await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Reopens the file before it is offered for download: a Word package must have its body and the document's first
 * words; a PDF must load and have pages. It says the file opens, never that its facts are right.
 */
export async function verifyDocFile(
  format: DocFormat,
  bytes: Uint8Array,
  document: ReturnType<typeof validateDocument>,
) {
  try {
    if (format === 'pdf') {
      if (Buffer.from(bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') throw new Error('bad');
      const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
      const pages = pdf.getPageCount();
      if (pages < 1) throw new Error('bad');
      return { pages };
    }
    const zip = await JSZip.loadAsync(bytes);
    const body = await zip.file('word/document.xml')?.async('string');
    if (!body) throw new Error('bad');
    const plain = body.replace(/<[^>]+>/g, '').replace(/\u200b/g, '');
    const first = documentText(document)
      .split(/\s+/)
      .find((word) => word.length > 1 && !/[&<>"']/.test(word));
    if (first && !plain.includes(first)) throw new Error('bad');
    return { paragraphs: (body.match(/<w:p[ >]/g) || []).length };
  } catch {
    throw new Error('ARTIFACT_VERIFICATION_FAILED');
  }
}

/** A PowerPoint file from Desktop's slide spec, in the bounded sheet worker, reopened and counted before saving. */
export async function createSlidesFile(
  spec: unknown,
  signal: AbortSignal,
  worker: (
    bytes: Buffer,
    args: { operation: 'slides_create'; spec: unknown },
    signal: AbortSignal,
    path: string,
  ) => Promise<any>,
) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new Error('INVALID_INPUT');
  const value = await worker(Buffer.alloc(0), { operation: 'slides_create', spec }, signal, SHEET_WORKER);
  const bytes = Buffer.from(String(value?.binary || ''), 'base64');
  if (!bytes.length || bytes.length > MAX_OFFICE_FILE_BYTES) throw new Error('ARTIFACT_VERIFICATION_FAILED');
  const expected = (spec as { slides?: unknown[] }).slides?.length ?? 0;
  let slides = 0;
  try {
    const zip = await JSZip.loadAsync(bytes);
    slides = Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).length;
  } catch {
    throw new Error('ARTIFACT_VERIFICATION_FAILED');
  }
  if (!expected || slides !== expected) throw new Error('ARTIFACT_VERIFICATION_FAILED');
  return { bytes, slides };
}

/** The browser sidecar's /pdf, with the render token the Workspace already holds for /render. */
export function sidecarPdfPrinter(
  browserUrl: string,
  token: () => string | undefined,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): PrintPdf {
  return async (html, settings) => {
    const bearer = token();
    let res: Response;
    try {
      res = await fetchImpl(`${browserUrl.replace(/\/$/, '')}/pdf`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        },
        body: JSON.stringify({ html, ...(settings ? { settings } : {}) }),
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      });
    } catch {
      if (signal.aborted) throw new Error('CANCELLED');
      throw new Error('PDF_UNAVAILABLE');
    }
    if (res.status === 429) throw new Error('PDF_BUSY');
    if (!res.ok || !String(res.headers.get('content-type') || '').startsWith('application/pdf'))
      throw new Error('PDF_UNAVAILABLE');
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > MAX_OFFICE_FILE_BYTES) throw new Error('TOOL_OUTPUT_LIMIT');
    return bytes;
  };
}

/**
 * doc_create reaches the web only from a Harness release whose protocol has it (LOOP_TOOLS and the registry); before
 * that pin the parser drops the request, so the AI is not told about a tool it cannot call.
 */
export const DOC_CREATE_IN_PROTOCOL = (LOOP_TOOLS as readonly string[]).includes('doc_create');

const DOC_CREATE_RULE = `- doc_create makes a Word (.docx) or PDF file in this Workspace, laid out like a STeP document export (TH Sarabun, Thai line breaks, embedded fonts). Use it when the employee asks for a Word or PDF file of something written in this chat. input=file name ending .docx or .pdf; top-level content=the whole document in Markdown (# title, ## headings, paragraphs, lists, | tables |). Example: {"tool":"doc_create","input":"สรุปการประชุม.docx","content":"# สรุปการประชุม\\n\\n## ประเด็นสำคัญ\\n\\n- ..."}. Only for an official document set args.documentTool=memo|letter|minutes|tor|project|other for the saraban layout, and write its parts as plain lines without # or bold (ส่วนราชการ …, ที่ …, วันที่ …, เรื่อง …, เรียน …, then the body); for the full official process (Skill checks, an agency form) tell the employee about ร่างเอกสาร. Keep [รอยืนยัน: …] for facts not confirmed: the file then says it is a draft and lists them on its last page. A PDF needs the organization's print service; if it is unavailable, offer .docx.
`;
const SLIDES_RULE = `- slides_create makes a PowerPoint (.pptx) file in this Workspace. input=file name ending .pptx; args.spec={"title":"...","slides":[{"title":"...","bullets":["..."]}]} with 1-20 slides. Each slide has a title (at most 80 characters) and at most one of: bullets (at most 5, each at most 140 characters), table {"headers":[at most 5],"rows":[at most 7 rows of the same length]} or chart {"type":"bar|line|pie","categories":[at most 8],"series":[{"name":"...","values":[numbers]}]} (pie: one series); optional notes (speaker notes) and source. Short points on the slide, detail in notes.
`;
const AFTER_RULE = `- After ${DOC_CREATE_IN_PROTOCOL ? 'doc_create or ' : ''}slides_create succeeds, put the returned link line in your answer exactly as given (it shows the file with open and download buttons) and say in one sentence what is in it and that it is a draft to check. A taken name is saved as "name (2)": use the returned name. Never say a file was made without a successful result. Excel, Word, PDF and PowerPoint are different formats: make the one the employee asked for.`;

/** The Workspace tool rules for Word, PDF and PowerPoint, placed with sheet_create's. */
export const OFFICE_FILE_INSTRUCTIONS =
  (DOC_CREATE_IN_PROTOCOL ? DOC_CREATE_RULE : '') + SLIDES_RULE + AFTER_RULE;
