// "บอกผู้ช่วย": a short Thai line typed above the feed. A few everyday asks are done right away without the AI (hide or
// snooze everything, stop a sender, track a reply); anything else opens the chat with the line, as typed.
export type AssistantCommand =
  | { type: 'snooze-all'; preset: '1h' | 'tomorrow' }
  | { type: 'mute'; value: string }
  | { type: 'follow'; title: string; afterHours: number; waitingOn?: string }
  | { type: 'chat'; text: string };

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

export function parseAssistantCommand(input: string): AssistantCommand | undefined {
  const text = squash(input);
  if (!text) return undefined;

  // "เลื่อนทั้งหมดไปพรุ่งนี้", "พักทุกเรื่อง 1 ชม."
  const snooze = /^(?:เลื่อน|พัก)\s*(?:ทั้งหมด|ทุกเรื่อง|หมดเลย)\s*(?:ไป)?\s*(.*)$/.exec(text);
  if (snooze) {
    const rest = snooze[1];
    if (/พรุ่งนี้/.test(rest)) return { type: 'snooze-all', preset: 'tomorrow' };
    if (!rest || /^(?:1|หนึ่ง)\s*(?:ชั่วโมง|ชม\.?)$/.test(rest)) return { type: 'snooze-all', preset: '1h' };
  }

  // "งดเตือน news@vendor.example", "งดเตือนจาก ข่าวประชาสัมพันธ์"
  const mute = /^(?:งดเตือน|ไม่ต้องเตือน)\s*(?:อีเมล)?\s*(?:จาก)?\s*(.+)$/.exec(text);
  if (mute && mute[1].length >= 2 && mute[1].length <= 200) return { type: 'mute', value: mute[1] };

  // "ติดตาม ร่าง TOR จาก ผอ. 2 วัน", "ตามเรื่องใบเสนอราคา พรุ่งนี้"
  const follow = /^(?:ติดตาม|ตาม)\s*(?:เรื่อง)?\s*(.+)$/.exec(text);
  if (follow) {
    let rest = follow[1];
    let afterHours = 24;
    const when = /\s*(?:อีก|ใน)?\s*(\d{1,3})\s*(วัน|ชั่วโมง|ชม\.?)\s*$/.exec(rest);
    if (when) {
      const n = Number(when[1]);
      afterHours = when[2] === 'วัน' ? n * 24 : n;
      rest = rest.slice(0, when.index);
    } else if (/\s*พรุ่งนี้\s*$/.test(rest)) {
      rest = rest.replace(/\s*พรุ่งนี้\s*$/, '');
    }
    let waitingOn: string | undefined;
    const from = /^(.+?)\s+(?:จาก|รอ)\s+(.+)$/.exec(rest);
    if (from) {
      rest = from[1];
      waitingOn = from[2];
    }
    const title = squash(rest);
    if (title.length >= 2 && afterHours >= 1 && afterHours <= 24 * 30)
      return { type: 'follow', title: title.slice(0, 140), afterHours, ...(waitingOn ? { waitingOn } : {}) };
  }

  return { type: 'chat', text };
}
