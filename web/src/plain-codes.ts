// Internal codes an AI answer sometimes repeats from a tool result or its instructions ("ระบบแจ้ง `CONTEXT_LIMIT`").
// Staff read them as noise, so the answer shows the plain Thai meaning instead. Display only: the saved answer keeps
// its text, and fenced code blocks (where a code may be the point) are left as written.

/** Each code as staff should read it, short enough to sit inside a sentence. */
export const PLAIN_CODES: Readonly<Record<string, string>> = {
  CONTEXT_LIMIT: 'ไฟล์ใหญ่เกินกว่าจะอ่านได้',
  PICTURE_TOO_LARGE: 'รูปใหญ่เกินกว่าจะอ่านได้',
  PICTURE_READ_UNAVAILABLE: 'ยังอ่านรูปจากไฟล์ไม่ได้',
  PICTURE_READ_FAILED: 'อ่านรูปไม่สำเร็จ',
  ATTACH_UNSUPPORTED: 'ยังอ่านไฟล์ชนิดนี้ไม่ได้',
  FILE_NOT_FOUND: 'ไม่พบไฟล์',
  INVALID_PATH: 'ที่อยู่ไฟล์ไม่ถูกต้อง',
  PRIVACY_REVIEW_REQUIRED: 'ติดการตรวจข้อมูลส่วนบุคคล',
  TOOL_OUTPUT_LIMIT: 'ข้อมูลมากเกินกว่าจะอ่านได้ในครั้งเดียว',
  TOOL_DENIED: 'ไม่ได้รับอนุญาต',
  AI_QUOTA: 'โควตา AI หมด',
  EXTRACTED_UNVERIFIED: 'ค่าที่ AI อ่านได้ ยังไม่ได้ตรวจเทียบต้นฉบับ',
  SOURCE_FACT: 'ตรวจเทียบต้นฉบับแล้ว',
  USER_INPUT: 'ข้อมูลที่กรอกเอง',
};

const CODE = Object.keys(PLAIN_CODES).join('|');
/** A code in backticks, or bare between non-word characters (never inside a longer name such as MY_CONTEXT_LIMIT). */
const INLINE = new RegExp('`(' + CODE + ')`|(?<![A-Za-z0-9_])(' + CODE + ')(?![A-Za-z0-9_])', 'g');
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** The answer with each known internal code outside fenced code blocks replaced by its plain Thai meaning. */
export function plainCodes(markdown: string): string {
  if (!/[A-Z]_[A-Z]/.test(markdown)) return markdown;
  const lines = markdown.split('\n');
  let fence = '';
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE.exec(lines[i]);
    if (fence) {
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length) fence = '';
      continue;
    }
    if (open) {
      fence = open[1];
      continue;
    }
    lines[i] = lines[i].replace(INLINE, (_all, quoted: string, bare: string) => PLAIN_CODES[quoted ?? bare]);
  }
  return lines.join('\n');
}
