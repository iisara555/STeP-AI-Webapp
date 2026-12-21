import type { DocumentToolId } from '../../packages/harness-core/vendor/desktop/document-tools.ts';
import { documentText, markdownDocument, type DraftNode } from '../../harness/desktop/src/draft.ts';
import { documentChecks } from '../../harness/desktop/src/saraban-checks.ts';

const field =
  /^(?:#{1,6}\s+)?(\*\*|__)?(ส่วนราชการ|ส่วนงาน|ที่|วันที่|เรื่อง|เรียน|อ้างถึง|สิ่งที่ส่งมาด้วย|หน่วยงาน|ตำแหน่ง|ครั้งที่|เมื่อ|ณ|ผู้มาประชุม|ผู้ไม่มาประชุม|ผู้เข้าร่วมประชุม|เริ่มประชุม(?:เวลา)?|เลิกประชุม(?:เวลา)?|ผู้จดรายงานการประชุม|ผู้ตรวจรายงานการประชุม|มติที่ประชุม|ชื่อโครงการ|ชื่องาน|ผู้รับผิดชอบ|โทรศัพท์|โทรสาร)(?=[ \t:：*_]|$)[ \t]*[:：]?[ \t]*\1[ \t]*[:：]?[ \t]*/;
const titles: Partial<Record<DocumentToolId, RegExp>> = {
  memo: /^บันทึกข้อความ$/,
  minutes: /^รายงานการประชุม/,
  tor: /^ขอบเขตของงาน/,
  project: /^(?:ข้อเสนอ|แบบเสนอ)โครงการ/,
  other: /^(?:ประกาศ|คำสั่ง|หนังสือรับรอง|รายงานผล|ข้อตกลง)/,
};

/** Prepare Markdown before parsing. Keep ordinary soft wraps, table cells and fenced examples intact. */
export function officialDraft(text: string, tool?: DocumentToolId) {
  if (!tool) return text;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const result: string[] = [];
  let fence = '';
  let header = true;
  for (const [rawIndex, raw] of lines.entries()) {
    const marker = /^\s*(```|~~~)/.exec(raw)?.[1];
    if (marker || fence || /^\s*\|/.test(raw)) {
      if (marker && (!fence || marker === fence)) fence = fence ? '' : marker;
      result.push(raw);
      continue;
    }
    for (const [partIndex, part] of raw.split(/<br\s*\/?>/i).entries()) {
      let line = part.trim();
      if (partIndex && result.at(-1)?.trim() && !field.test(line)) result.push('');
      if (!result.length) {
        const name = line
          .replace(/^#{1,6}\s+/, '')
          .replace(/^(\*\*|__)(.+)\1$/, '$2')
          .trim();
        if (titles[tool]?.test(name)) line = '# ' + name;
      }
      if (/^(\*\*|__)([^*_]+)\1$/.test(line) && field.test(line.slice(2, -2))) line = line.slice(2, -2);
      const label = field.exec(line);
      if (label) line = (label[2] + ' ' + line.slice(label[0].length)).trimEnd();
      if (/^(?:เรื่อง|เรียน)(?:\s|$)/.test(line)) header = false;
      if (tool === 'memo' && header) {
        if (/^ที่\s/.test(line)) {
          const dateAt = line.search(/[ \t]+(?=(?:\*\*|__)?วันที่(?:[ \t:：]|\*\*|__))/);
          if (dateAt > 0) {
            const date = line.slice(dateAt).trimStart();
            const dateLabel = field.exec(date);
            if (dateLabel) line = line.slice(0, dateAt) + '\tวันที่ ' + date.slice(dateLabel[0].length);
          }
        }
        if (/^วันที่\s/.test(line)) {
          let i = result.length - 1;
          while (i >= 0 && !result[i].trim()) i--;
          if (i >= 0 && /^ที่\s/.test(result[i]) && !/\sวันที่\s/.test(result[i])) {
            result.splice(i, result.length - i, result[i] + '\t' + line);
            continue;
          }
        }
      }
      const date = tool === 'letter' && /^\s*[๐-๙0-9]{1,2}\s+\S+\s+(?:พ\.ศ\.\s*)?[๐-๙0-9]{4}$/.test(line);
      const separate = date || /^(?:ประกาศ ณ วันที่|สั่ง ณ วันที่|ให้ไว้ ณ วันที่)/.test(line);
      if (separate && result.at(-1)?.trim()) result.push('');
      if (label || separate || /^\(.+\)$|^ขอแสดงความ/.test(line)) {
        // A Markdown hard break on the preceding line must not swallow a new field.
        if (result.length) result[result.length - 1] = result[result.length - 1].trimEnd();
        result.push(line);
      } else result.push(line === part.trim() ? part : line);
      if (separate && lines[rawIndex + 1]?.trim()) result.push('');
    }
  }
  return result.join('\n').trim();
}

export function otherVariant(request: string) {
  const match =
    /^(?:ช่วย|ขอให้|กรุณา|รบกวน)?\s*(?:ยก)?(?:ร่าง|เขียน|จัดทำ|สร้าง)\s*(ประกาศ|คำสั่ง|หนังสือรับรอง)/.exec(
      request.trim(),
    );
  return (
    match &&
    ({ ประกาศ: 'announcement', คำสั่ง: 'order', หนังสือรับรอง: 'certificate' } as Record<string, string>)[
      match[1]
    ]
  );
}

export function officialLayout(tool?: DocumentToolId, variant?: string) {
  return tool === 'other' && ['announcement', 'order', 'certificate'].includes(variant || '')
    ? 'letter'
    : tool;
}

/** Only group the consecutive title lines for print. Keep the editor and saved nodes independent. */
export function printDocument(document: DraftNode, variant?: string): DraftNode {
  if (variant === 'certificate') {
    const blocks = [...(document.content || [])];
    // Certificates have no salutation to end the letterhead. Mark the break before the
    // attestation so the letter renderer does not indent the body as a sender address.
    const body = blocks.findIndex((node) =>
      /^(?:หนังสือ(?:รับรอง)?ฉบับนี้|ขอรับรอง|ขอให้คำรับรอง|[^\n]{1,120}ขอรับรองว่า)/.test(
        documentText(node).trim(),
      ),
    );
    if (body > 0 && blocks[body].type === 'paragraph') {
      blocks.splice(body, 0, { type: 'heading', attrs: { level: 3 }, content: [] });
    }
    return { ...document, content: blocks };
  }
  if (variant !== 'announcement' && variant !== 'order') return document;
  const [title, ...rest] = document.content ?? [];
  if (title?.type !== 'title' || !/^(ประกาศ|คำสั่ง)/.test(documentText(title))) return document;
  const content = [...(title.content ?? [])];
  while (rest[0]?.type === 'paragraph' && /^(?:ที่|เรื่อง)\s/.test(documentText(rest[0]))) {
    content.push({ type: 'hardBreak' }, ...(rest.shift()!.content ?? []));
  }
  return { ...document, content: [{ ...title, content }, ...rest] };
}

export function missingParts(draft: string, rich?: DraftNode, tool?: DocumentToolId, variant?: string) {
  if (!tool || !draft.trim()) return [];
  const doc = rich ?? markdownDocument(draft);
  const missing = documentChecks(doc, tool).flatMap((check) => (check.code === 'missing' ? check.parts : []));
  const lines = (doc.content || []).map((node) => documentText(node).trim());
  const check = (label: string, pattern: RegExp) => {
    if (!lines.some((line) => pattern.test(line))) missing.push(label);
  };
  if (tool === 'memo') check('บันทึกข้อความ', /^บันทึกข้อความ$/);
  if (tool === 'letter')
    check('วัน เดือน ปี', /^(?:วันที่\s|[๐-๙0-9]{1,2}\s+\S+\s+(?:พ\.ศ\.\s*)?[๐-๙0-9]{4})/);
  if (tool === 'minutes') {
    check('ชื่อการประชุม', /^รายงานการประชุม|^ชื่อการประชุม/);
    check('วันประชุม', /^(?:เมื่อ|วัน เวลา|วันที่)/);
    check('สถานที่', /^(?:ณ\s|สถานที่|วัน เวลา สถานที่)/);
    check('เริ่มประชุม', /^เริ่มประชุม/);
  }
  if (tool === 'other' && officialLayout(tool, variant) === 'letter') {
    if (variant !== 'certificate') check('เรื่อง', /^เรื่อง\s/);
    if (variant !== 'announcement') check('ที่', /^ที่\s/);
    check('วัน เดือน ปี', /^(?:ประกาศ|สั่ง|ให้ไว้)\s+ณ\s+วันที่/);
    check('ชื่อผู้ลงนาม', /^\(.{1,160}\)$/);
  }
  return missing;
}
