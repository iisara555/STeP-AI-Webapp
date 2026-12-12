// Extract short, attributed excerpts. Calendar content is untrusted display text, never a prompt.
export function invitation(description: unknown, location: unknown) {
  const clean = (value: unknown) =>
    typeof value === 'string'
      ? value
          .slice(0, 16000)
          .replace(/<(br|\/p|\/div|\/li)\b[^>]{0,2000}>/gi, '\n')
          .replace(/<[^>]{1,2000}>/g, '')
          .replace(/&nbsp;/gi, ' ')
          .replace(/&amp;/gi, '&')
          .replace(/&quot;/gi, '"')
          .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
          .replace(/ +/g, ' ')
          .replace(/\n+/g, '\n')
          .trim()
      : '';
  const original = clean(description);
  const points: { topic?: string; decision?: string; preparation?: string } = {};
  let fallback = '';
  for (const part of original.split(
    /\n|[;•]|(?<=[.!?])\s+|\s+(?=(?:วาระ|เตรียม|ต้องตัดสินใจ|ตัดสินใจ|เรื่องที่คุย|agenda|decision|prepare)\s*[:：])/i,
  )) {
    const line = part.replace(/^[\s*-]+/, '').trim();
    if (
      !line ||
      /https?:\/\/|@|dial.in|join (?:the )?meeting|passcode|รหัสผ่าน|meeting id|เข้าร่วมด้วย/i.test(line)
    )
      continue;
    const excerpt = line.length > 170 ? line.slice(0, 167) + '…' : line;
    if (/ตัดสินใจ|ขออนุมัติ|พิจารณา|ลงมติ|เลือกแนวทาง|decision|decide|approve/i.test(line))
      points.decision ??= excerpt;
    else if (/เตรียม|โปรดนำ|กรุณานำ|อ่านล่วงหน้า|bring|prepare|pre-read/i.test(line))
      points.preparation ??= excerpt;
    else if (/วาระ|หารือ|หัวข้อ|เป้าหมาย|วัตถุประสงค์|พูดคุย|agenda|discuss|objective/i.test(line))
      points.topic ??= excerpt;
    else if (!fallback && line.length > 5) fallback = excerpt;
  }
  if (!points.topic && fallback) points.topic = fallback;
  return {
    ...points,
    location: clean(location).slice(0, 160),
    original: original.slice(0, 4000),
    truncated: original.length > 4000 || (typeof description === 'string' && description.length > 16000),
  };
}
