import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readCalendarEvents, threeMonthsAfter } from '../src/google-calendar.ts';
import { cloudGoogleInvocation } from '../src/google-reads.ts';
import { googleInstructions } from '../src/google-tool.ts';

const range = {
  calendarId: 'team@example.test',
  timeMin: '2026-12-06T00:00:00+07:00',
  timeMax: '2027-03-06T00:00:00+07:00',
};
const signal = new AbortController().signal;
const allDay = (id: string, start: string, end: string) => ({
  id,
  start: { date: start },
  end: { date: end },
});

test('three calendar months use Thai midnight and clamp the destination month end', () => {
  assert.equal(threeMonthsAfter('2026-12-06'), '2027-03-06');
  assert.equal(threeMonthsAfter('2026-01-31'), '2026-04-30');
  assert.equal(threeMonthsAfter('2027-11-30'), '2028-02-29');
  const instructions = googleInstructions(
    { account: 'test@example.test', services: ['calendar-read'] },
    Date.parse('2026-12-05T18:00:00Z'),
  );
  assert.match(instructions, /2026-12-06T00:00:00\+07:00 through 2027-03-06T00:00:00\+07:00/);
});

test('the overview follows every page, including an empty page with another token', async () => {
  const calls: unknown[] = [];
  const result = (await readCalendarEvents(
    async (op, params) => {
      calls.push([op, params]);
      switch (params?.pageToken) {
        case 'second':
          return { items: [], nextPageToken: 'last' };
        case 'last':
          return {
            items: [
              allDay('multiple-days', '2026-12-09', '2026-12-11'),
              { ...allDay('cancelled', '2026-12-11', '2026-12-12'), status: 'cancelled' },
              allDay('late', '2027-03-05', '2027-03-06'),
            ],
          };
        default:
          return { items: [allDay('multiple-days', '2026-12-09', '2026-12-11')], nextPageToken: 'second' };
      }
    },
    range,
    signal,
  )) as any;
  assert.deepEqual(
    calls,
    [undefined, 'second', 'last'].map((pageToken) => [
      'calendar.events',
      { ...range, calendarShape: 'overview', ...(pageToken ? { pageToken } : {}) },
    ]),
  );
  assert.equal(result.readCoverage.complete, true);
  assert.equal(result.totalEvents, 2);
  assert.equal(result.days.length, 90);
  assert.deepEqual(
    result.days.filter((d: { events: number }) => d.events > 0),
    [
      { date: '2026-12-09', events: 1 },
      { date: '2026-12-10', events: 1 },
      { date: '2027-03-05', events: 1 },
    ],
  );
});

test('an unfinished overview exposes a continuation and does not report unread days as empty', async () => {
  let requests = 0;
  const result = (await readCalendarEvents(
    async () => ({
      items: [allDay('read', '2026-12-06', '2026-12-07')],
      nextPageToken: 'page-' + ++requests,
    }),
    range,
    signal,
  )) as any;
  assert.equal(requests, 16);
  assert.equal(result.readCoverage.complete, false);
  assert.equal(result.readCoverage.endOfResults, false);
  assert.equal(result.nextPageToken, 'page-16');
  assert.deepEqual(result.days, [{ date: '2026-12-06', events: 1 }]);
  const last = (await readCalendarEvents(
    async () => ({ items: [allDay('last', '2027-03-05', '2027-03-06')] }),
    { ...range, pageToken: result.nextPageToken },
    signal,
  )) as any;
  assert.equal(last.readCoverage.complete, false);
  assert.equal(last.readCoverage.endOfResults, true);
  assert.deepEqual(last.days, [{ date: '2027-03-05', events: 1 }]);
});

test('a detailed agenda keeps the next page token ahead of bounded results', async () => {
  const title = 'หัวข้อยาว '.repeat(80);
  const rows = Array.from({ length: 8 }, (_, n) => ({
    ...allDay(String(n), '2026-12-09', '2026-12-10'),
    summary: title,
    description: 'ข้อมูลยาว '.repeat(4_000),
    location: 'ห้องประชุม'.repeat(35),
    attendees: [{ email: 'not-needed@example.test' }],
  }));
  const result = (await readCalendarEvents(
    async (_op, params) => {
      const page = Number(params?.pageToken || 0);
      return {
        items: rows.map((row) => ({ ...row, id: page + '-' + row.id })),
        nextPageToken: String(page + 1),
      };
    },
    { ...range, view: 'events' },
    signal,
  )) as any;
  const output = JSON.stringify(result);
  assert.equal(result.readCoverage.complete, false);
  assert.ok(result.readCoverage.reasons.includes('EVENT_OUTPUT_LIMIT'));
  assert.equal(result.items.length, Number(result.nextPageToken) * 8);
  assert.ok(output.length < 12_000);
  assert.doesNotMatch(output, /not-needed|ข้อมูลยาว/);
});

test('the Cloud forwards compact Google requests without changing date bounds or read scope', () => {
  const invocation = cloudGoogleInvocation({
    operation: 'calendar.events',
    params: { ...range, calendarShape: 'overview', query: 'ค้นหานัด', pageToken: 'two' },
  });
  const url = new URL(invocation.url);
  assert.equal(invocation.method, 'GET');
  assert.equal(url.origin, 'https://www.googleapis.com');
  assert.equal(url.searchParams.get('calendarId'), null);
  assert.equal(url.searchParams.get('timeMin'), range.timeMin);
  assert.equal(url.searchParams.get('timeMax'), range.timeMax);
  assert.equal(url.searchParams.get('pageToken'), 'two');
  assert.equal(url.searchParams.get('q'), 'ค้นหานัด');
  assert.equal(url.searchParams.get('maxResults'), '250');
  assert.doesNotMatch(url.searchParams.get('fields')!, /description|attendees|summary/);
  assert.ok(invocation.scopes.some((scope) => scope.endsWith('calendar.events.readonly')));
});
