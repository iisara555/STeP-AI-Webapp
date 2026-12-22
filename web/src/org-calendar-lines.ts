// The admin page's STeP calendar as plain lines, so a circular's dates can be pasted in.
export type OrgDateRow = {
  date: string;
  title: string;
  kind: 'holiday' | 'deadline' | 'event';
  note?: string;
};
export const ORG_KIND_WORDS: Record<OrgDateRow['kind'], string> = {
  holiday: 'หยุด',
  deadline: 'กำหนดส่ง',
  event: 'กิจกรรม',
};

/** One line per date: "2026-12-31 | หยุด | วันสิ้นปี | หมายเหตุ". Easy to paste from a circular. */
export function parseOrgDates(text: string): { dates: OrgDateRow[]; bad: number[] } {
  const dates: OrgDateRow[] = [];
  const bad: number[] = [];
  text.split('\n').forEach((line, index) => {
    if (!line.trim()) return;
    const [date = '', word = '', title = '', note = ''] = line.split('|').map((part) => part.trim());
    const kind = (Object.keys(ORG_KIND_WORDS) as OrgDateRow['kind'][]).find(
      (k) => ORG_KIND_WORDS[k] === word,
    );
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !kind || !title || title.length > 120 || note.length > 300)
      bad.push(index + 1);
    else dates.push({ date, kind, title, ...(note ? { note } : {}) });
  });
  return { dates, bad };
}
