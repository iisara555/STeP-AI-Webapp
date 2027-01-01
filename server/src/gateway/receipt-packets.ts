// Cloud Workspace claim packets ("ผู้ช่วยเบิกจ่าย · ชุดเอกสารเบิกจ่าย"): wraps Desktop's ReceiptPackets store,
// DOCX generators (FM-AF-014 and AFP payment voucher), PDF packet merger and evidence reader for multi-user
// server storage. No Chromium print window runs on the server; packet cover/voucher PDFs render via pdf-lib + Sarabun.
import fontkit from '@pdf-lib/fontkit';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { paymentVoucherDocx } from '../../../harness/desktop/electron/afp-payment-voucher.ts';
import {
  loadPacketPdf,
  mergePacketPdf,
  ReceiptPackets,
  receiptSourceToken,
} from '../../../harness/desktop/electron/receipt-packets.ts';
import { packetIndex, receiptVoucherDocx } from '../../../harness/desktop/electron/receipt-voucher.ts';
import {
  ACTIVITY_LABELS,
  evidenceChecklist,
  FINANCE_LABELS,
  inferActivity,
  storedEvidenceGuidance,
} from '../../../harness/desktop/src/afp-evidence.ts';
import {
  blankPaymentVoucher,
  PAYMENT_METHOD_LABELS,
  paymentVoucherAmounts,
  paymentVoucherAssessment,
  type PaymentVoucher,
} from '../../../harness/desktop/src/afp-payment-voucher.ts';
import { classifyEvidenceText, type SourceReading } from '../../../harness/desktop/src/evidence-reading.ts';
import { CLAIM_CATEGORY_LABELS } from '../../../harness/desktop/src/receipt-compliance.ts';
import {
  blankReceiptVoucher,
  FM014_REFERENCE,
  formatSatang,
  moneySatang,
  PACKET_DOCUMENT_LABELS,
  PACKET_LIMITS,
  packetAssessment,
  packetCategoryTotals,
  packetText,
  thaiBahtWords,
  voucherTotal,
  type PacketListItem,
  type ReceiptPacket,
  type ReceiptVoucher,
  type ReviewedReceipt,
} from '../../../harness/desktop/src/receipt-packet.ts';
import { expenseCodeLabel } from '../../../harness/desktop/src/receipt-workflow.ts';
import {
  CLAIM_MONEY,
  CLAIM_USES,
  claimCode,
  claimDeadline,
  claimGroupLabel,
  claimListItem,
  claimProgress,
  claimRows,
  parseClaim,
  type ClaimListItem,
  type ClaimPacket,
} from '../../../packages/harness-core/src/claim-rules.ts';
import { thaiDate } from '../../../harness/desktop/src/receipt-compliance.ts';
const HARNESS_ROOT = resolve(import.meta.dirname, '../../../harness');
import { parse, UserId } from '../workspace/contract.ts';
import { GatewayError } from './runs.ts';
import { SidecarQueue } from './sidecar-queue.ts';

export type PacketExportFormat =
  'packet-pdf' | 'voucher-docx' | 'blank-docx' | 'disbursement-docx' | 'blank-disbursement-docx';

type StoreShape = {
  packets: Record<string, ReceiptPacket>;
  origins: Record<string, string>;
};

const A4: [number, number] = [595.28, 841.89];
const MARGIN_X = 44;
const TOP_Y = A4[1] - 48;
const BOTTOM_Y = 52;
const FONT_CACHE: { regular?: Uint8Array; bold?: Uint8Array } = {};
const wordSegmenter = new Intl.Segmenter('th', { granularity: 'word' });

function ensureFontResourcesPath() {
  const proc = process as NodeJS.Process & { resourcesPath?: string };
  if (!proc.resourcesPath) {
    const assets = join(HARNESS_ROOT, 'desktop', 'assets');
    if (existsSync(join(assets, 'document-fonts', 'manifest.json'))) {
      proc.resourcesPath = assets;
    }
  }
}

async function sarabunFonts() {
  const dir = join(HARNESS_ROOT, 'desktop', 'assets', 'document-fonts');
  if (!FONT_CACHE.regular) FONT_CACHE.regular = await readFile(join(dir, 'sarabun-new-regular.ttf'));
  if (!FONT_CACHE.bold) FONT_CACHE.bold = await readFile(join(dir, 'sarabun-new-bold.ttf'));
  return { regular: FONT_CACHE.regular, bold: FONT_CACHE.bold };
}

function wrapThai(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    if (!rawLine) {
      lines.push('');
      continue;
    }
    let current = '';
    for (const seg of wordSegmenter.segment(rawLine)) {
      const candidate = current + seg.segment;
      if (!current || font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current.trimEnd());
        current = seg.segment.trimStart();
      }
    }
    if (current) lines.push(current.trimEnd());
  }
  return lines.length ? lines : [''];
}

class PdfWriter {
  page: PDFPage;
  y = TOP_Y;
  readonly maxWidth = A4[0] - MARGIN_X * 2;
  constructor(
    readonly doc: PDFDocument,
    readonly regular: PDFFont,
    readonly bold: PDFFont,
  ) {
    this.page = doc.addPage(A4);
  }
  ensure(needed: number) {
    if (this.y - needed < BOTTOM_Y) {
      this.page = this.doc.addPage(A4);
      this.y = TOP_Y;
    }
  }
  heading(text: string, size = 18) {
    this.ensure(size + 14);
    for (const line of wrapThai(text, this.bold, size, this.maxWidth)) {
      this.page.drawText(line, { x: MARGIN_X, y: this.y, size, font: this.bold, color: rgb(0.1, 0.1, 0.1) });
      this.y -= size * 1.35;
    }
    this.y -= 4;
  }
  subheading(text: string, size = 14) {
    this.y -= 4;
    this.ensure(size + 10);
    for (const line of wrapThai(text, this.bold, size, this.maxWidth)) {
      this.page.drawText(line, {
        x: MARGIN_X,
        y: this.y,
        size,
        font: this.bold,
        color: rgb(0.15, 0.15, 0.15),
      });
      this.y -= size * 1.35;
    }
  }
  line(text: string, options: { bold?: boolean; size?: number; indent?: number; muted?: boolean } = {}) {
    const size = options.size ?? 13;
    const font = options.bold ? this.bold : this.regular;
    const x = MARGIN_X + (options.indent ?? 0);
    const width = this.maxWidth - (options.indent ?? 0);
    const color = options.muted ? rgb(0.35, 0.35, 0.35) : rgb(0.1, 0.1, 0.1);
    for (const part of wrapThai(text, font, size, width)) {
      this.ensure(size * 1.35);
      if (part) this.page.drawText(part, { x, y: this.y, size, font, color });
      this.y -= size * 1.35;
    }
  }
  table(
    headers: string[],
    rows: string[][],
    widths: number[],
    rightAlignCols = new Set<number>(),
    size = 11.5,
  ) {
    const drawRow = (cells: string[], isBold: boolean) => {
      const font = isBold ? this.bold : this.regular;
      const wrapped = cells.map((cell, i) => wrapThai(cell, font, size, Math.max(20, widths[i] - 8)));
      const lineCount = Math.max(1, ...wrapped.map((w) => w.length));
      const rowHeight = lineCount * (size * 1.3) + 8;
      this.ensure(rowHeight);
      const top = this.y + size - 2;
      let cx = MARGIN_X;
      for (let i = 0; i < widths.length; i++) {
        this.page.drawRectangle({
          x: cx,
          y: top - rowHeight,
          width: widths[i],
          height: rowHeight,
          borderWidth: 0.6,
          borderColor: rgb(0.55, 0.55, 0.55),
          ...(isBold ? { color: rgb(0.94, 0.94, 0.94) } : {}),
        });
        const cellLines = wrapped[i] || [''];
        cellLines.forEach((textLine, lineIdx) => {
          const ty = top - 4 - size - lineIdx * (size * 1.3);
          let tx = cx + 4;
          if (rightAlignCols.has(i) && textLine) {
            tx = cx + widths[i] - 4 - font.widthOfTextAtSize(textLine, size);
          }
          if (textLine) this.page.drawText(textLine, { x: tx, y: ty, size, font, color: rgb(0.1, 0.1, 0.1) });
        });
        cx += widths[i];
      }
      this.y = top - rowHeight - size - 2;
    };
    drawRow(headers, true);
    for (const row of rows) drawRow(row, false);
    this.y += 4;
  }
}

async function createPdfWithSarabun() {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const { regular, bold } = await sarabunFonts();
  const regFont = await doc.embedFont(regular, { subset: false });
  const boldFont = await doc.embedFont(bold, { subset: false });
  return { doc, writer: new PdfWriter(doc, regFont, boldFont) };
}

/** The claim's own papers on the cover, the same rows the page shows. */
function writeClaimChecklist(writer: PdfWriter, packet: ClaimPacket) {
  const claim = packet.claim!;
  const code = claimCode(claim.code)!;
  writer.subheading('เอกสารของเรื่องนี้');
  writer.line(
    [
      `${claimGroupLabel(code)} ${code.name}`,
      code.asksUse && claim.use ? CLAIM_USES[claim.use] : '',
      claim.money ? CLAIM_MONEY[packet.mode][claim.money] : '',
    ]
      .filter(Boolean)
      .join(' · '),
  );
  const deadline = claimDeadline(packet);
  if (deadline?.due)
    writer.line(`รายงานขอความเห็นชอบ ภายใน ${thaiDate(deadline.due)} (ยังไม่หักวันหยุดราชการ)`);
  for (const row of claimRows(packet)) {
    if (!row.done && (row.optional || row.skipped)) {
      if (row.skipped) writer.line(`• ${row.label} — ผู้จัดทำระบุว่าไม่ต้องใช้`, { size: 12, indent: 8 });
      continue;
    }
    const checked = row.sources.every((doc) => doc.pages.every((page) => !page.included || page.checked));
    writer.line(`• ${row.label} — ${!row.done ? 'ยังไม่มี' : checked ? 'มีแล้ว' : 'มีแล้ว รอตรวจเทียบ'}`, {
      size: 12,
      indent: 8,
    });
  }
}

async function renderCoverPdf(
  packet: ClaimPacket,
  coverPages: number,
  voucherPages: number,
  disbursementPages: number,
) {
  const { doc, writer } = await createPdfWithSarabun();
  const assessment = packetAssessment(packet);
  const total = voucherTotal(packet.voucher);
  const index = packetIndex(packet, coverPages, voucherPages, disbursementPages);
  const guidance = storedEvidenceGuidance(packet.guidance);
  const context = inferActivity(packet);
  const checklist = evidenceChecklist(packet);
  const totals = packetCategoryTotals(packet);
  const claimed = Boolean(claimCode(packet.claim?.code ?? ''));
  // A claim made on the web page is complete when its own papers are, not when the Desktop form's fields are.
  const prepared = claimed
    ? packet.claim!.finished &&
      !claimProgress(packet).missing.length &&
      !assessment.missing.some((item) => item === 'voucher-review' || item === 'disbursement-review')
    : assessment.status === 'prepared-for-afp';

  writer.heading('สรุปชุดเอกสารเบิกจ่าย');
  writer.line(`เรื่อง: ${packet.title}`);
  writer.line(`โครงการ: ${packet.project || 'ยังไม่ระบุ'}`);
  writer.line(`วัตถุประสงค์: ${packet.purpose || 'ยังไม่ระบุ'}`);
  writer.line(
    `ประเภทงาน: ${packet.mode === 'paid' ? 'จ่ายแล้ว — เตรียมเบิกคืนหรือเคลียร์เงินยืม' : 'รอจ่าย — เตรียมเอกสารให้ฝ่ายการเงิน'}`,
  );
  writer.line(
    `ผลตรวจข้อมูล: ${
      prepared ? 'ข้อมูลที่ระบุได้รับการตรวจเทียบแล้ว — รอ AFP ตรวจ' : 'ร่าง — ยังมีข้อมูลหรือหลักฐานรอตรวจ'
    }`,
    { bold: true },
  );
  writer.line(
    'เป็นการจัดชุดและตรวจข้อมูลเบื้องต้น ไม่ใช่การยืนยันสิทธิ งบประมาณ หรือการอนุมัติจ่ายเงิน เอกสารที่ต้องใช้ขึ้นกับประเภทค่าใช้จ่ายและข้อกำหนดปัจจุบันของ AFP',
    { size: 11.5, muted: true },
  );

  if (claimed) writeClaimChecklist(writer, packet);
  else if (
    context.activity ||
    guidance.finance !== 'unknown' ||
    guidance.category !== 'unsure' ||
    guidance.extra.some((item) => item.label.trim())
  ) {
    writer.subheading('รายการตรวจตามบริบท');
    writer.line(
      `หมวด: ${CLAIM_CATEGORY_LABELS[guidance.category]} · กิจกรรม: ${
        context.activity ? ACTIVITY_LABELS[context.activity] : 'ยังไม่แน่ใจ'
      } · กรณีการเงิน: ${FINANCE_LABELS[guidance.finance]}`,
    );
    const statusLabels = {
      checked: 'พบหน้าที่ตรวจเทียบแล้ว',
      unchecked: 'พบในชุด รอตรวจเทียบ',
      suggested: 'ชื่อไฟล์คล้ายกัน รอยืนยันประเภท',
      missing: 'ยังไม่พบหน้าที่ระบุประเภท',
    };
    for (const item of checklist) {
      writer.line(`• ${item.label} — ${statusLabels[item.status]}`, { size: 12, indent: 8 });
    }
    for (const extra of guidance.extra.filter((item) => item.label.trim())) {
      const linked =
        extra.sourceId &&
        packet.documents.some((doc) => doc.id === extra.sourceId && doc.pages.some((page) => page.included));
      writer.line(
        `• ${extra.label} — ${linked ? 'เชื่อมไฟล์ไว้ โปรดตรวจหน้าที่เลือก' : 'ยังไม่เชื่อมไฟล์ที่มีหน้าเลือก'}`,
        { size: 12, indent: 8 },
      );
    }
  }

  if (totals.length) {
    writer.subheading('ยอดรวมตามหมวดย่อย');
    for (const row of totals) {
      const label =
        row.category === 'unsure'
          ? 'ยังไม่ระบุหมวด'
          : row.key === 'B?'
            ? 'หมวด B ยังไม่ระบุหมวดย่อย'
            : row.category === 'B'
              ? expenseCodeLabel(row.code)
              : CLAIM_CATEGORY_LABELS[row.category];
      const suffix =
        row.status === 'over'
          ? ' (เกินเพดาน 10,000 บาท)'
          : row.status === 'check'
            ? ' (รวมเกิน 10,000 บาท โปรดตรวจการแยก)'
            : row.status === 'unset'
              ? ' (ยังไม่ได้เทียบเพดาน)'
              : '';
      writer.line(
        `• ${label} — ${row.receipts} ใบ ${formatSatang(row.total)} บาท${suffix}${
          row.unreadable ? ` · อ่านยอดไม่ได้ ${row.unreadable} ใบ` : ''
        }`,
        { size: 12, indent: 8 },
      );
    }
  }

  if (packet.includeVoucher) {
    writer.line(
      `ร่างใบสำคัญรับเงิน ${FM014_REFERENCE.code} อยู่หน้า ${coverPages + 1}${
        voucherPages > 1 ? `–${coverPages + voucherPages}` : ''
      } · ยอดตามร่าง ${total === null ? 'ยังไม่ครบ' : `${formatSatang(total)} บาท`} · ${
        packet.voucher.checked ? 'ตรวจข้อมูลแล้ว' : 'รอตรวจข้อมูล'
      }`,
      { size: 12 },
    );
  }
  if (packet.includeDisbursement) {
    writer.line(
      `ร่างใบสำคัญจ่ายสำหรับ AFP อยู่หน้า ${coverPages + voucherPages + 1}${
        disbursementPages > 1 ? `–${coverPages + voucherPages + disbursementPages}` : ''
      } · ยังไม่ใช่การอนุมัติหรือคำสั่งจ่าย`,
      { size: 12 },
    );
  }

  writer.subheading('สารบัญเอกสารในชุด');
  writer.table(
    ['ลำดับ', 'เอกสาร', 'ประเภท / ผลตรวจ', 'หน้าต้นฉบับ', 'หน้าในชุด'],
    index.map((entry, i) => [
      String(i + 1),
      entry.name,
      `${entry.kinds}\n${entry.checked ? 'ตรวจเทียบแล้ว' : 'รอตรวจ'}`,
      entry.sourcePages,
      entry.outputPages,
    ]),
    [38, 190, 145, 72, 62],
  );
  writer.line(
    `ชุดงาน ${packet.id} · ฉบับ ${packet.revision} · อ้างอิง QP-AF-003 ข้อ 4.2 และ QP-AF-004 (รอ AFP ตรวจตามอำนาจหน้าที่)`,
    { size: 10.5, muted: true },
  );
  return Buffer.from(await doc.save());
}

async function renderReceiptVoucherPdf(voucher: ReceiptVoucher) {
  const { doc, writer } = await createPdfWithSarabun();
  const blank = (text: string, n = 36) => text.trim() || '.'.repeat(n);
  writer.heading('ใบสำคัญรับเงิน');
  writer.line('อุทยานวิทยาศาสตร์และเทคโนโลยี มหาวิทยาลัยเชียงใหม่', { bold: true });
  writer.line(`วันที่ ${blank(voucher.date, 40)}`);
  writer.line(`ข้าพเจ้า ${blank(voucher.recipient, 60)}`);
  writer.line(`ที่อยู่ ${blank(voucher.address, 65)}`);
  writer.line(`ได้รับเงินจาก ${blank(voucher.payer, 50)} ดังรายการต่อไปนี้`);
  const total = voucherTotal(voucher);
  const rows = voucher.items.map((item, i) => [
    item.description || item.amount ? String(i + 1) : '',
    item.description || '',
    item.amount || '',
  ]);
  while (rows.length < 10) rows.push(['', '', '']);
  rows.push([
    '',
    total === null
      ? 'จำนวนเงินตัวอักษร ..............................................'
      : thaiBahtWords(total),
    total === null ? 'รวม ..........' : formatSatang(total),
  ]);
  writer.table(['ที่', 'รายการ', 'จำนวนเงิน (บาท)'], rows, [36, 360, 111], new Set([2]), 12);
  writer.line(
    `ลงชื่อ ........................................... ผู้รับเงิน (${blank(voucher.recipient, 28)})`,
  );
  writer.line(
    `ลงชื่อ ........................................... ผู้จ่ายเงิน (${blank(voucher.payerSignatory, 28)})`,
  );
  writer.line('ร่างสำหรับตรวจทานและลงนาม · FM-AF-014 V.02', { size: 10.5, muted: true });
  return Buffer.from(await doc.save());
}

async function renderPaymentVoucherPdf(packet: ReceiptPacket, voucher: PaymentVoucher = packet.disbursement) {
  const { doc, writer } = await createPdfWithSarabun();
  const missing = (text: string) => text.trim() || '............................................';
  const figure = (value: string) => {
    const satang = moneySatang(value);
    return satang === null ? value : formatSatang(satang);
  };
  const itemNet = (item: PaymentVoucher['items'][number]) => {
    const g = moneySatang(item.gross),
      w = moneySatang(item.withholding),
      d = moneySatang(item.deduction);
    return g === null || w === null || d === null || w + d > g ? null : g - w - d;
  };
  const totals = paymentVoucherAmounts(voucher);
  writer.heading('ร่างใบสำคัญจ่ายสำหรับ AFP ตรวจ');
  writer.line('ร่างข้อมูลเพื่อ AFP ตรวจ ไม่ใช่การอนุมัติหรือคำสั่งจ่ายเงิน', { bold: true, size: 12.5 });
  writer.line(`เลขที่ ${voucher.number.trim() || '[รอ AFP ออกเลข]'}    วันที่ ${missing(voucher.date)}`);
  writer.line(`ผู้จ่ายเงิน / หน่วยงาน: ${missing(voucher.payer)}`);
  writer.line(`ผู้รับเงิน: ${missing(voucher.payee)}`);
  writer.line(`เรื่อง: ${missing(packet.title)}`);
  writer.line(`โครงการ / หน่วยงาน: ${missing(packet.project)}`);
  writer.line(`วัตถุประสงค์: ${missing(packet.purpose)}`);
  writer.line(
    `วิธีจ่าย: ${PAYMENT_METHOD_LABELS[voucher.method]}    รหัสบัญชี: ${missing(voucher.accountCode)}`,
  );
  writer.line(`เอกสารอ้างอิง: ${missing(voucher.reference)}`);
  const rows = voucher.items.map((item) => [
    item.description,
    figure(item.gross),
    figure(item.withholding),
    figure(item.deduction),
    itemNet(item) === null ? '' : formatSatang(itemNet(item)!),
  ]);
  rows.push([
    'รวม (บาท)',
    totals.gross === null ? 'รอยืนยัน' : formatSatang(totals.gross),
    totals.withholding === null ? 'รอยืนยัน' : formatSatang(totals.withholding),
    totals.deduction === null ? 'รอยืนยัน' : formatSatang(totals.deduction),
    totals.net === null ? 'รอยืนยัน' : formatSatang(totals.net),
  ]);
  writer.table(
    ['รายการจ่าย', 'ยอดรายการ', 'หัก ณ ที่จ่าย', 'หักอื่น', 'สุทธิ'],
    rows,
    [203, 76, 76, 76, 76],
    new Set([1, 2, 3, 4]),
    11.5,
  );
  writer.line(
    totals.net === null
      ? 'จำนวนเงินสุทธิเป็นตัวอักษร [รอยืนยันยอดหัก]'
      : `จำนวนเงินสุทธิเป็นตัวอักษร ${thaiBahtWords(totals.net)}`,
    { bold: true },
  );
  writer.line(
    paymentVoucherAssessment(voucher, packet.voucher).status === 'prepared-for-afp'
      ? 'ข้อมูลที่ระบุตรวจเทียบแล้ว — รอ AFP ตรวจตามอำนาจหน้าที่'
      : 'ยังมีข้อมูลหรือยอดหักรอตรวจเทียบหลักฐาน',
  );
  if (voucher.note) writer.line(`หมายเหตุ: ${voucher.note}`);
  writer.line(
    `ผู้จัดทำ (${missing(voucher.preparedBy)})  ·  ผู้ตรวจสอบ (${missing(voucher.checkedBy)})  ·  ผู้อนุมัติ (${missing(voucher.approvedBy)})`,
    { size: 11.5 },
  );
  writer.line('โครงร่างจาก QP-AF-004 · ต้องเทียบแบบควบคุมของ AFP', { size: 10.5, muted: true });
  return Buffer.from(await doc.save());
}

/** Per-user atomic JSON record adapter compatible with Desktop's ReceiptPackets class. */
function userPacketRecords(storeFile: string) {
  let state: StoreShape | null = null;
  const load = (): StoreShape => {
    if (state) return state;
    try {
      const parsed = JSON.parse(readFileSync(storeFile, 'utf8')) as Partial<StoreShape>;
      state = {
        packets: parsed.packets && typeof parsed.packets === 'object' ? parsed.packets : {},
        origins: parsed.origins && typeof parsed.origins === 'object' ? parsed.origins : {},
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') state = { packets: {}, origins: {} };
      else throw error;
    }
    return state;
  };
  const save = () => {
    const data = load();
    mkdirSync(join(storeFile, '..'), { recursive: true, mode: 0o700 });
    const temp = `${storeFile}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify(data), { mode: 0o600 });
      renameSync(temp, storeFile);
    } catch (error) {
      try {
        rmSync(temp, { force: true });
      } catch {
        // ignore cleanup failure
      }
      throw error;
    }
  };
  return {
    get<T>(kind: string, id: string): T | undefined {
      const data = load();
      return (kind === 'receipt-packet-origin' ? data.origins[id] : data.packets[id]) as T | undefined;
    },
    put(kind: string, id: string, value: unknown) {
      const data = load();
      if (kind === 'receipt-packet-origin') data.origins[id] = String(value);
      else data.packets[id] = value as ReceiptPacket;
      save();
    },
    list<T>(kind: string): T[] {
      const data = load();
      return Object.values(kind === 'receipt-packet-origin' ? data.origins : data.packets) as T[];
    },
    remove(kind: string, id: string) {
      const data = load();
      if (kind === 'receipt-packet-origin') delete data.origins[id];
      else delete data.packets[id];
      save();
    },
  };
}

/**
 * What reading a case file found. Besides the Harness reasons, `queued` means the file is still waiting for the OCR:
 * ask again and the same reading answers. `busy` means the OCR queue was full, or the wait or the reading ran out of
 * time: nothing is wrong with the file, the person can try again later.
 */
export type PacketSourceReading = Omit<SourceReading, 'reason'> & {
  reason?: SourceReading['reason'] | 'queued' | 'busy';
};

/** The OCR could not take the file now (full queue, waited too long, read too long, or said so itself). */
function ocrBusy(error: unknown) {
  return (
    (error instanceof GatewayError && error.code === 'OCR_BUSY') ||
    (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
  );
}

type PacketReadingJob = { promise: Promise<PacketSourceReading>; done?: PacketSourceReading };

/** Under the web's 25-second request limit, with room for the file to load first. */
export const PACKET_READ_REPLY_MS = 15_000;
const PACKET_READING_KEEP_MS = 10 * 60_000;
/** One OCR read of a claim file may take this long once it leaves the queue. */
export const PACKET_OCR_TIMEOUT_MS = 120_000;

function sortedReading(text: string, via: 'text' | 'ocr'): PacketSourceReading {
  const found = classifyEvidenceText(text);
  return found ? { kind: found.kind, cue: found.cue, via } : { kind: null, via };
}

export class ReceiptPacketService {
  private readonly dataRoot: string;
  private readonly ocrUrl?: string;
  private readonly ocrQueue?: SidecarQueue;
  private readonly http: typeof fetch;
  private readonly privacy?: (text: string) => {
    action: string;
    redactedText?: string;
    redactionApplied?: boolean;
  };
  private readonly docPrivacy?: (
    path: string,
    opts: { scan?: boolean; includeRedacted?: boolean },
  ) => Promise<any>;
  private queues = new Map<string, Promise<unknown>>();
  /** OCR readings of case files still running, or read and not yet asked for again. */
  private readonly readings = new Map<string, PacketReadingJob>();
  private readonly readReplyMs: number;
  private privacyLoader?: Promise<void>;

  constructor(options: {
    dataRoot: string;
    ocrUrl?: string;
    ocrQueue?: SidecarQueue;
    http?: typeof fetch;
    privacy?: (text: string) => { action: string; redactedText?: string; redactionApplied?: boolean };
    docPrivacy?: (path: string, opts: { scan?: boolean; includeRedacted?: boolean }) => Promise<any>;
    /** How long a read request waits before it answers `queued`; the web gives up on a request after 25 s. */
    readReplyMs?: number;
  }) {
    this.dataRoot = resolve(options.dataRoot);
    this.ocrUrl = options.ocrUrl;
    this.ocrQueue = options.ocrQueue;
    this.http = options.http ?? fetch;
    this.privacy = options.privacy;
    this.docPrivacy = options.docPrivacy;
    this.readReplyMs = options.readReplyMs ?? PACKET_READ_REPLY_MS;
  }

  private storeFor(actor: string) {
    const owner = parse(UserId, actor, 'INVALID_ID');
    const base = join(this.dataRoot, 'users', owner, 'receipt-packets');
    const records = userPacketRecords(join(base, 'store.json'));
    return { packets: new ReceiptPackets(records, join(base, 'files')), records };
  }

  private runSerialized<T>(
    actor: string,
    fn: (packets: ReceiptPackets, records: ReturnType<typeof userPacketRecords>) => T | Promise<T>,
  ): Promise<T> {
    const prev = this.queues.get(actor) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => {
        const { packets, records } = this.storeFor(actor);
        return fn(packets, records);
      });
    this.queues.set(actor, next);
    next
      .finally(() => {
        if (this.queues.get(actor) === next) this.queues.delete(actor);
      })
      .catch(() => {});
    return next;
  }

  /** Each case with what its row on the claims page says: code, total, papers still missing. */
  list(actor: string): Promise<(PacketListItem & { claim: ClaimListItem })[]> {
    return this.runSerialized(actor, (packets) =>
      packets.list().map((item) => ({ ...item, claim: claimListItem(packets.get(item.id)) })),
    );
  }

  create(actor: string): Promise<ReceiptPacket> {
    return this.runSerialized(actor, (packets) => packets.create());
  }

  get(actor: string, id: unknown): Promise<ReceiptPacket> {
    return this.runSerialized(actor, (packets) => packets.get(id));
  }

  /** The Harness checks and keeps the packet; the claim's answers are checked here and kept beside it. */
  save(actor: string, packet: ClaimPacket): Promise<ClaimPacket> {
    return this.runSerialized(actor, (packets, records) => {
      const claim =
        packet.claim === undefined ? undefined : parseClaim(packet.claim, packets.get(packet.id).documents);
      const saved = packets.save(packet);
      if (!claim) return saved;
      const next: ClaimPacket = { ...saved, claim };
      records.put('receipt-packet', next.id, next);
      return next;
    });
  }

  /** One of the packet's own files, to look at again or keep. */
  source(actor: string, id: unknown, sourceId: unknown) {
    return this.runSerialized(actor, async (packets) => {
      const packet = packets.get(id);
      const source = packet.documents.find((doc) => doc.id === sourceId);
      if (!source) throw new GatewayError('PACKET_SOURCE_NOT_FOUND');
      return {
        bytes: await packets.sourceBytes(packet, source),
        name: source.name,
        mime: { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg' }[source.extension],
      };
    });
  }

  importDisbursement(actor: string, id: unknown, revision: unknown): Promise<ReceiptPacket> {
    return this.runSerialized(actor, (packets) => packets.importDisbursement(id, revision));
  }

  removeSource(actor: string, id: unknown, revision: unknown, sourceId: unknown): Promise<ReceiptPacket> {
    return this.runSerialized(actor, (packets) => packets.remove(id, revision, sourceId));
  }

  delete(actor: string, id: unknown): Promise<boolean> {
    return this.runSerialized(actor, (packets) => packets.delete(id));
  }

  addSources(
    actor: string,
    id: unknown,
    revision: unknown,
    files: { name: string; bytes: Buffer }[],
    reviewed?: ReviewedReceipt,
  ) {
    if (!files.length || files.length > PACKET_LIMITS.documents)
      throw new GatewayError('PACKET_DOCUMENT_LIMIT');
    let total = 0;
    const prepared = files.map((file) => {
      const name = basename(String(file.name || '').replace(/\\/g, '/'));
      const rawExt = extname(name).slice(1).toLowerCase();
      if (!['pdf', 'png', 'jpg', 'jpeg'].includes(rawExt)) throw new GatewayError('PACKET_SOURCE_LIMIT');
      if (!file.bytes.length || file.bytes.length > PACKET_LIMITS.sourceBytes)
        throw new GatewayError('PACKET_SOURCE_LIMIT');
      total += file.bytes.length;
      if (total > PACKET_LIMITS.totalBytes) throw new GatewayError('PACKET_SOURCE_LIMIT');
      return {
        name,
        extension: rawExt === 'jpeg' ? 'jpg' : rawExt,
        bytes: file.bytes,
      };
    });
    return this.runSerialized(actor, async (packets) => {
      if (reviewed) {
        if (
          prepared.length !== 1 ||
          reviewed.checked !== true ||
          reviewed.sourceToken !== receiptSourceToken(prepared[0].bytes)
        )
          throw new GatewayError('PACKET_REVIEW_STALE');
        const packet = await packets.add(id, revision, prepared, reviewed);
        return { packet, skipped: [] as string[] };
      }
      return packets.addNew(id, revision, prepared);
    });
  }

  /**
   * Reads one file of a case to sort it. A picture or scanned PDF waits in the shared OCR queue as background work,
   * apart from the request: when it is not read within `PACKET_READ_REPLY_MS` the answer is `queued`, the reading goes
   * on, and asking again for the same file joins it. Only the sorted kind is kept, never the file's text.
   */
  async readSource(actor: string, id: unknown, sourceId: unknown): Promise<PacketSourceReading> {
    const { packet, source, path, bytes } = await this.runSerialized(actor, async (packets) => {
      const p = packets.get(id);
      const s = p.documents.find((doc) => doc.id === sourceId);
      if (!s) throw new GatewayError('PACKET_SOURCE_NOT_FOUND');
      const raw = await packets.sourceBytes(p, s);
      return { packet: p, source: s, path: packets.path(p.id, s.id), bytes: raw };
    });

    if (source.extension === 'pdf') {
      const extract =
        this.docPrivacy ??
        (await import(pathToFileURL(join(HARNESS_ROOT, 'src/modules/privacy/document.js')).href))
          .evaluateDocumentPrivacy;
      const report: any = await extract(path, { scan: false, includeRedacted: true }).catch(() => null);
      if (typeof report?.redactedText === 'string' && report.redactedText.trim())
        return sortedReading(report.redactedText, 'text');
    }
    if (!this.ocrUrl)
      return { kind: null, via: 'none', reason: source.extension === 'pdf' ? 'no-text' : 'ocr-off' };

    // The key holds the owner: a packet and source id found above belong to this actor.
    const key = `${actor}\u0000${packet.id}\u0000${source.id}`;
    let job = this.readings.get(key);
    if (!job) {
      const started: PacketReadingJob = {
        promise: this.ocrReading(source.extension, bytes).then((reading) => {
          started.done = reading;
          // Nobody may come back for it: forget it after a while.
          const timer = setTimeout(() => {
            if (this.readings.get(key) === started) this.readings.delete(key);
          }, PACKET_READING_KEEP_MS);
          timer.unref?.();
          return reading;
        }),
      };
      job = started;
      this.readings.set(key, job);
    }
    const reading =
      job.done ??
      (await new Promise<PacketSourceReading | undefined>((settle) => {
        const timer = setTimeout(() => settle(undefined), this.readReplyMs);
        timer.unref?.();
        void job.promise.then((value) => {
          clearTimeout(timer);
          settle(value);
        });
      }));
    if (!reading) return { kind: null, via: 'none', reason: 'queued' };
    if (this.readings.get(key) === job) this.readings.delete(key);
    return reading;
  }

  /** OCR of one picture or scanned PDF, waiting in the shared queue as background work; never rejects. */
  private async ocrReading(extension: string, bytes: Buffer): Promise<PacketSourceReading> {
    try {
      const base = this.ocrUrl!.replace(/\/$/, '');
      const runOcr = () =>
        this.http(`${base}/api/ocr?filename=document.${extension}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: bytes as Uint8Array<ArrayBuffer>,
          signal: AbortSignal.timeout(PACKET_OCR_TIMEOUT_MS),
        });
      const response = await (this.ocrQueue ? this.ocrQueue.run(runOcr, { background: true }) : runOcr());
      if (response.status === 429 || response.status === 503)
        return { kind: null, via: 'none', reason: 'busy' };
      const body = (await response.json().catch(() => null)) as {
        ok?: unknown;
        result?: { text?: unknown };
      } | null;
      if (
        response.ok &&
        body?.ok === true &&
        typeof body.result?.text === 'string' &&
        body.result.text.trim()
      )
        return sortedReading(body.result.text, 'ocr');
    } catch (error) {
      // A full queue or a timeout is not a file without text, nor an OCR that is switched off.
      if (ocrBusy(error)) return { kind: null, via: 'none', reason: 'busy' };
      return { kind: null, via: 'none', reason: extension === 'pdf' ? 'no-text' : 'ocr-off' };
    }
    return { kind: null, via: 'none', reason: 'no-text' };
  }

  async exportPacket(
    actor: string,
    id: unknown,
    revision: unknown,
    format: PacketExportFormat,
  ): Promise<{ bytes: Buffer; mime: string; filename: string }> {
    ensureFontResourcesPath();
    const { packet, sources } = await this.runSerialized(actor, async (packets) => {
      const p = packets.get(id, revision);
      if (format !== 'packet-pdf')
        return { packet: p, sources: [] as { source: ReceiptPacket['documents'][number]; bytes: Buffer }[] };
      const list: { source: ReceiptPacket['documents'][number]; bytes: Buffer }[] = [];
      for (const source of p.documents) {
        if (!source.pages.some((page) => page.included)) continue;
        list.push({ source, bytes: await packets.sourceBytes(p, source) });
      }
      return { packet: p, sources: list };
    });

    if (format === 'disbursement-docx' || format === 'blank-disbursement-docx') {
      const bytes = await paymentVoucherDocx(
        format === 'blank-disbursement-docx' ? { ...packet, title: '', project: '', purpose: '' } : packet,
        format === 'blank-disbursement-docx' ? blankPaymentVoucher() : packet.disbursement,
      );
      return {
        bytes,
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        filename: `AFP-payment-voucher-${format === 'blank-disbursement-docx' ? 'template' : 'draft'}.docx`,
      };
    }

    if (format === 'voucher-docx' || format === 'blank-docx') {
      const bytes = await receiptVoucherDocx(
        format === 'blank-docx' ? blankReceiptVoucher() : packet.voucher,
      );
      return {
        bytes,
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        filename: `FM-AF-014-${format === 'blank-docx' ? 'template' : 'draft'}.docx`,
      };
    }

    const voucher = packet.includeVoucher ? await renderReceiptVoucherPdf(packet.voucher) : undefined;
    const voucherPages = voucher ? (await loadPacketPdf(voucher)).getPageCount() : 0;
    const disbursement = packet.includeDisbursement ? await renderPaymentVoucherPdf(packet) : undefined;
    const disbursementPages = disbursement ? (await loadPacketPdf(disbursement)).getPageCount() : 0;
    if (!sources.length && !voucher && !disbursement) throw new GatewayError('PACKET_EMPTY');

    let coverPages = 1;
    let cover: Buffer = Buffer.alloc(0);
    for (let pass = 0; pass < 3; pass++) {
      cover = await renderCoverPdf(packet, coverPages, voucherPages, disbursementPages);
      const measured = (await loadPacketPdf(cover)).getPageCount();
      if (measured === coverPages) break;
      coverPages = measured;
    }
    const bytes = await mergePacketPdf(cover, voucher, sources, disbursement);
    return {
      bytes,
      mime: 'application/pdf',
      filename: `receipt-packet-${packet.id.slice(0, 8)}.pdf`,
    };
  }

  async privacyPreview(rawText: string) {
    const context = packetText(String(rawText || ''), 600);
    const evaluate =
      this.privacy ??
      (await import(pathToFileURL(join(HARNESS_ROOT, 'src/modules/privacy/index.js')).href))
        .evaluatePrivacyGate;
    const review = evaluate(context);
    if (review.action === 'block-external' || typeof review.redactedText !== 'string')
      throw new GatewayError('PRIVACY_REVIEW_REQUIRED');
    return {
      text: review.redactedText,
      redacted: review.redactionApplied === true,
      action: review.action,
    };
  }
}
