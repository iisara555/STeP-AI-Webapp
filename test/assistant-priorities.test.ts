import test from 'node:test';
import assert from 'node:assert/strict';
import { priorities, shortlist, currentBrief } from '../web/src/assistant-priorities.ts';

const now = Date.parse('2026-12-13T02:00:00Z');
const at = (minutes: number) => new Date(now + minutes * 60000).toISOString();
const slot = (start: number, end: number) => ({
  title: 'งาน ' + start,
  start: at(start),
  end: at(end),
  allDay: false,
});
const mail = { id: 'm', subject: 'เอกสาร', from: 'ทีมทดสอบ', snippet: 'ข้อความจำลอง', receivedAt: at(-5) };
function example(): Parameters<typeof priorities>[0] {
  return {
    generatedAt: at(-20),
    dateLabel: '13 ธ.ค.',
    headline: 'ตัวอย่าง',
    sourcesUsed: ['calendar', 'tasks', 'gmail'],
    meetingsToday: [slot(-20, 0), slot(35, 55), slot(12, 40), slot(75, 90)],
    unreadImportantEmails: [mail, { ...mail, id: 'u', subject: 'ขออนุมัติ' }],
    dueTasks: [
      { id: 'next', title: 'นัดส่งงาน', due: at(1440) },
      { id: 'late', title: 'งานค้าง', due: at(-1440) },
    ],
  };
}

test('shows immediate preparation, real overlap and one next step per source without dropping other work', () => {
  const brief = example();
  const { first, rest } = shortlist(priorities(brief, now));
  assert.deepEqual(
    first.map((x) => x.source),
    ['calendar', 'tasks', 'gmail'],
  );
  const [meeting, task, message] = first;
  assert.ok(meeting.source === 'calendar' && meeting.minutes === 12 && meeting.conflict?.title === 'งาน 35');
  assert.ok(task.source === 'tasks' && task.due === 'late' && task.task.id === 'late');
  assert.ok(message.source === 'gmail' && message.urgent && message.mail.id === 'u');
  assert.equal(rest.length, 4);
  assert.equal(brief.dueTasks[0].id, 'next');
  assert.equal(brief.meetingsToday.length, 4);
});
test('checks Bangkok date, omits expired or invalid meetings and avoids inventing deadlines', () => {
  const brief = example();
  brief.meetingsToday = [
    slot(5, 5),
    slot(-30, -1),
    { ...slot(0, 400), allDay: true },
    { ...slot(30, 50), start: 'invalid' },
  ];
  brief.dueTasks = [{ id: 't', title: 'ยังไม่ระบุ', due: 'n/a' }];
  const rows = priorities(brief, now);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].source, 'gmail');
  assert.ok(rows.some((x) => x.source === 'tasks' && x.due === 'unknown'));
  assert.equal(currentBrief(brief, Date.parse('2026-12-13T16:59:59Z')), true);
  assert.deepEqual(priorities(brief, Date.parse('2026-12-13T17:00:00Z')), []);
  assert.deepEqual(priorities({ ...brief, generatedAt: 'invalid' }, now), []);
});
test('handles a tasks-only brief and treats adjacent calendar slots as distinct', () => {
  const brief = example();
  brief.sourcesUsed = ['tasks'];
  assert.deepEqual(
    priorities(brief, now).map((x) => x.source),
    ['tasks', 'tasks'],
  );
  brief.sourcesUsed = ['calendar'];
  brief.meetingsToday = [slot(20, 30), slot(30, 50)];
  assert.ok(priorities(brief, now).every((x) => x.source === 'calendar' && !x.conflict));
});

test('prioritizes an overdue task without Calendar and respects explicit non-urgent subjects', () => {
  const brief = example();
  brief.sourcesUsed = ['tasks', 'gmail'];
  brief.unreadImportantEmails = [
    { ...mail, subject: 'ไม่เร่งด่วน' },
    { ...mail, id: 'a', subject: 'No action required' },
    { ...mail, id: 'b', subject: 'ด่วน' },
  ];
  const rows = priorities(brief, now);
  assert.equal(rows[0].source, 'tasks');
  assert.deepEqual(
    rows.flatMap((row) => (row.source === 'gmail' ? [row.urgent] : [])),
    [true, false, false],
  );
});
