// What changed on the web, in words for STeP staff, newest first. The ✨ button in the title bar opens these notes,
// and shows a dot while the newest one is unseen. docs/progress.md keeps the technical detail.
//
// When a deploy changes what staff see or can do, add a note at the top with the next number and the day it went
// live (Bangkok). Only what is live on :10000, one short line per change, no code names.

export type WebReleaseNote = {
  /** Counts up by one for each note; the account remembers the newest number it has seen. */
  n: number;
  /** The day it went live, YYYY-MM-DD (Bangkok). */
  date: string;
  items: string[];
};

export const WEB_RELEASE_NOTES: WebReleaseNote[] = [
  {
    n: 8,
    date: '2026-12-26',
    items: [
      'คำตอบเรื่อง STeP มีผลตรวจกับเอกสารอยู่ใต้คำตอบ ถ้ามีข้อความที่ไม่พบในเอกสารจะเตือนให้ตรวจก่อนใช้',
    ],
  },
  {
    n: 7,
    date: '2026-12-25',
    items: [
      'หน้าเบิกจ่ายใหม่ชื่อ “เรื่องเบิก” ตอบ 3 ข้อ แล้วบอกว่าต้องใช้เอกสารอะไร ขาดอะไร แนบได้ในแถวเลย',
      'รองรับหมวด A, B และ BV ครบทุกข้อ บอกวันครบกำหนดส่งรายงาน และเตือนเมื่อเลยกำหนด',
      'เรื่องที่ทำค้างไว้ไม่หายเมื่อรีเฟรช และถาม AI ต่อได้โดยไม่ต้องเล่าใหม่',
    ],
  },
  {
    n: 6,
    date: '2026-12-25',
    items: [
      'แก้หน้าชุดเอกสารเบิกจ่ายค้างหลังกดแนบหลักฐาน ปิดตัวเลือกไฟล์โดยไม่เลือกก็ทำงานต่อได้',
      'ถาม AI ได้ว่ากำลังใช้โมเดลอะไร และเดือนนี้ใช้ไปเท่าไร',
    ],
  },
  {
    n: 5,
    date: '2026-12-25',
    items: [
      'หน้าตรวจใบเสร็จอ่านง่ายขึ้น ต้นฉบับกับผลตรวจอยู่ที่เดิมทุกขั้น บอก 6 เรื่องที่ต้องดู กดแก้ในแถวได้เลย',
      'เทียบต้นฉบับแล้วกดบันทึกปุ่มเดียว แล้วไปต่อที่ชุดเอกสารเบิกจ่ายได้ทันที',
      'ใบจากร้านสะดวกซื้อไม่ถูกเตือนเรื่องชื่อผู้ซื้อหรือลายเซ็นที่ไม่มีอยู่แล้ว',
    ],
  },
  {
    n: 4,
    date: '2026-12-25',
    items: [
      'ปุ่ม มีอะไรใหม่ บนแถบด้านบน (มือถืออยู่ในเมนู) มีจุดสีเหลืองเมื่อมีอัปเดตที่ยังไม่ได้ดู',
      'มือถือ: รูปโปรไฟล์กับปุ่มตั้งค่าอยู่ท้ายเมนูตลอด ไม่ต้องเลื่อนลงไปหา',
      'iPhone: หมุนจอแล้วตัวหนังสือกลับขนาดเดิม ไม่ค้างใหญ่',
    ],
  },
  {
    n: 3,
    date: '2026-12-24',
    items: [
      'ให้ AI คำนวณ วิเคราะห์ไฟล์ Excel และทำกราฟได้ AI รันโค้ดในกล่องปิดที่ไม่ต่ออินเทอร์เน็ต',
      'ขอให้ AI ทำไฟล์ Word, PDF หรือ PowerPoint จากแชตได้ ไฟล์อยู่ใน เอกสาร',
      'ปุ่ม “ค้นลึก” ค้นเว็บหลายแหล่งแล้วเขียนรายงานภาษาไทยพร้อมอ้างอิง',
      'บอก AI ให้ตั้งงานตั้งเวลาได้ เช่น “ร่างสรุปงานทุกวันศุกร์ 4 โมงเย็น” แล้วกดยืนยันบนการ์ด',
      'AI จดความจำให้เองระหว่างคุย กดเลิกทำได้ทันที ปิดได้ที่หน้าการตั้งค่า หัวข้อข้อมูลและความเป็นส่วนตัว',
      'AI แก้รูป ทำเสียงพูดภาษาไทย ทำวิดีโอสไลด์ และตอบคำถามเจาะจุดในรูปที่เก็บไว้ได้',
      'เชื่อม Notion ของคุณได้ที่หน้าการตั้งค่า หัวข้อแอปอื่น',
    ],
  },
  {
    n: 2,
    date: '2026-12-23',
    items: [
      'เลือกระดับการคิดของ AI ได้เองข้างแหล่ง AI ในกล่องแชต ระดับสูงคิดละเอียดขึ้นแต่ใช้เวลานานขึ้น',
      'หัวข้อหน้าเริ่มงานเปลี่ยนตามงานที่รอ วัน และเวลา',
      'ประกาศจากผู้ดูแลขึ้นเป็นป๊อปอัปครั้งเดียว กดรับทราบแล้วไม่ขึ้นอีกทุกเครื่อง',
    ],
  },
  {
    n: 1,
    date: '2026-12-22',
    items: ['AI เปิดเอกสารหรือค้นหลายอย่างพร้อมกันในคำตอบเดียว ตอบเร็วขึ้น'],
  },
];

/** The newest note's number, 0 when there are none. */
export const LATEST_NOTE = WEB_RELEASE_NOTES.reduce((max, note) => Math.max(max, note.n), 0);

/** Whether someone who last saw note `seen` has something new to read. */
export const hasUnseen = (seen: number) => seen < LATEST_NOTE;

const MONTHS = [
  'ม.ค.',
  'ก.พ.',
  'มี.ค.',
  'เม.ย.',
  'พ.ค.',
  'มิ.ย.',
  'ก.ค.',
  'ส.ค.',
  'ก.ย.',
  'ต.ค.',
  'พ.ย.',
  'ธ.ค.',
];

/** "2026-12-24" → "24 ธ.ค. 2569", the way dates read elsewhere in the app. */
export function noteDate(date: string) {
  const [y, m, d] = date.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y + 543}`;
}
