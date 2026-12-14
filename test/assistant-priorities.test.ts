import { preferredFormat, recommendWork, ownTasks, ownNotes } from '../web/src/assistant-work.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  priorities,
  shortlist,
  currentBrief,
  invitationSummary,
  mailRequest,
} from '../web/src/assistant-priorities.ts';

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

test('connects a task to a specific authorized email and chooses advice from the snippet or sender', () => {
  const task = { id: 'a', title: 'ร่างอีเมลขออนุมัติแผนจัดกิจกรรม', status: 'review' };
  const brief = example();
  brief.unreadImportantEmails = [
    { ...mail, subject: 'Re: ขออนุมัติแผนจัดกิจกรรม', snippet: 'รบกวนตรวจไฟล์แนบ' },
  ];
  const pref = { title: 'รูปแบบอีเมล', body: 'เขียนอีเมลเป็นข้อสั้น ๆ', preference: true };
  const [tip] = recommendWork([task], [{ ...pref, expires: now }, pref], brief, now);
  assert.equal(tip.action, 'attachment');
  assert.equal(tip.note, pref);
  assert.equal(preferredFormat(tip.note), 'bullets');
  assert.equal(preferredFormat({ ...pref, body: 'ไม่ต้องตอบเป็นข้อ' }), undefined);
  assert.equal(tip.mail, brief.unreadImportantEmails[0]);
  brief.unreadImportantEmails[0].from = 'no-reply@example.test';
  assert.equal(recommendWork([task], [], brief, now)[0].action, 'notification');
  brief.sourcesUsed = ['tasks'];
  assert.equal(recommendWork([task], [], brief, now)[0].mail, undefined);
  brief.sourcesUsed = ['gmail'];
  assert.equal(recommendWork([task], [], brief, now + 86400000)[0].mail, undefined);
});
test('requires a specific connection, can work offline and never recommends closed tasks or expired notes', () => {
  const task = { id: 'r', title: 'เขียนอีเมลโครงการดอกแก้ว', status: 'waiting' };
  const note = { title: 'ส่งมอบโครงการดอกแก้ว', body: 'ตรวจรายชื่อผู้รับ', preference: false };
  const brief = example();
  brief.unreadImportantEmails = [{ ...mail, subject: 'อีเมลโครงการอื่น', snippet: 'ส่งอีเมลขออนุมัติ' }];
  assert.equal(recommendWork([task], [{ ...note, expires: now }], brief, now)[0].note, undefined);
  assert.equal(recommendWork([task], [], brief, now)[0].mail, undefined);
  assert.equal(recommendWork([task], [note], null, now)[0].note, note);
  assert.deepEqual(recommendWork([{ ...task, status: 'completed' }], [note], null, now), []);
  brief.unreadImportantEmails[0].snippet = 'โครงการดอกแก้ว ต้องตอบภายในวันนี้';
  assert.equal(recommendWork([task], [], brief, now)[0].action, 'deadline');
  assert.equal(recommendWork([], [note], brief, now).length, 0);
  brief.unreadImportantEmails[0].subject = 'อัปเดตโครงการดอกแก้ว';
  assert.equal(recommendWork([], [note], brief, now)[0].note, note);
});
test('restricts work to this user and workspace, and to confirmed private memories', () => {
  const scope = { tenant: 'a', user: 'me', workspace: null };
  const row = {
    tenant_id: 'a',
    owner_id: 'me',
    workspace_id: null,
    visibility: 'private',
    id: 'own',
    title: 'ตัวอย่าง',
    version: 1,
    draft: '',
    confirmed: true,
    expires_at: null,
    kind: 'project',
    origin: 'manual',
    body: 'รายละเอียด',
    created_at: at(-1),
  } as const;
  const rows = [
    row,
    { ...row, tenant_id: 'b' },
    { ...row, owner_id: 'other' },
    { ...row, workspace_id: 'another' },
    { ...row, visibility: 'workspace' as const },
  ];
  assert.equal(ownNotes([...rows, { ...row, confirmed: false }], scope).length, 1);
  assert.equal(ownTasks(rows, scope).length, 1);
});

test('invitation summaries keep Bangkok time and fall back for ambiguous dates or zones', () => {
  const subject = 'Invitation: (Team) Project day @ Thu Dec 24, 2026 9am - 4pm (GMT+7) (Example)';
  assert.deepEqual(invitationSummary(subject), {
    title: '(Team) Project day',
    when: '24 ธ.ค. 2569 · 09:00–16:00',
  });
  assert.equal(
    invitationSummary(subject.replace('9am - 4pm', '12am - 12:30pm'))?.when,
    '24 ธ.ค. 2569 · 00:00–12:30',
  );
  for (const uncertain of [
    'No schedule',
    subject.replace('GMT+7', 'GMT+8'),
    subject.replace('24,', '32,'),
    subject.replace('9am', '8pm'),
    subject.replace('Thu', 'Sat'),
  ])
    assert.equal(invitationSummary(uncertain), undefined);
});

test('only a short request from the authorized excerpt becomes a quote', () => {
  assert.equal(
    mailRequest('สวัสดีครับ\nรบกวนส่งงบฉบับแก้ไขก่อนเที่ยง\nขอบคุณครับ'),
    'รบกวนส่งงบฉบับแก้ไขก่อนเที่ยง',
  );
  assert.equal(mailRequest('กรุณาส่งก่อน 16.30 น.'), 'กรุณาส่งก่อน 16.30 น.');
  assert.equal(mailRequest('Please review https://example.org'), undefined);
  assert.equal(mailRequest('FYI'), undefined);
  assert.equal(mailRequest('Please ' + 'a'.repeat(140)), undefined);
});
