import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GoogleService } from '../src/gateway/google.ts';
import { cloudGoogleInvocation } from '../src/google-reads.ts';
import { formatGoogleWriteConfirmation, googleInstructions, googleOperations } from '../src/google-tool.ts';

const CLIENT = 'synthetic-client.apps.googleusercontent.com';
const SCOPES = ['drive.file', 'documents', 'spreadsheets', 'presentations'];
const jwt = (claims: object) =>
  ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');
const RSVP = {
  title: 'ตอบรับงานสังเคราะห์',
  description: 'กรุณาตอบภายใน ๒๕ มกราคม ๒๕๗๐',
  audience: 'anyone',
  questions: [
    { title: 'ชื่อหน่วยงาน', type: 'short', required: true },
    { title: 'เข้าร่วมหรือไม่', type: 'choice', required: true, options: ['เข้าร่วม', 'ไม่สะดวก'] },
    { title: 'อาหารที่แพ้', type: 'long' },
    { title: 'รอบที่เข้าร่วม', type: 'checkboxes', options: ['เช้า', 'บ่าย'] },
    { title: 'วันที่มาถึง', type: 'date' },
  ],
};
const request = (body: Record<string, unknown> = RSVP) => ({ operation: 'forms.createForm', body });

type Call = { url: string; method: string; body: any };
/** Google Forms and Drive, as far as the Gateway talks to them. `fail` answers the first call to a URL with an error. */
async function google(
  fail?: { url: RegExp; status: number; message?: string },
  get?: (url: URL) => object | undefined,
) {
  const calls: Call[] = [];
  const fetcher = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (status: number, data: unknown) =>
      new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    if (url === 'https://oauth2.googleapis.com/token')
      return json(200, {
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        expires_in: 3600,
        scope: SCOPES.map((s) => 'https://www.googleapis.com/auth/' + s).join(' '),
        id_token: jwt({ aud: CLIENT, email: 'alice@step.example', email_verified: true }),
      });
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (fail?.url.test(url))
      return json(fail.status, { error: { code: fail.status, message: fail.message ?? 'synthetic' } });
    const found = (init?.method ?? 'GET') === 'GET' && get?.(new URL(url));
    if (found) return json(200, found);
    if (url === 'https://forms.googleapis.com/v1/forms')
      return json(200, {
        formId: 'form_1',
        info: { title: RSVP.title },
        responderUri: 'https://docs.google.com/forms/d/e/synthetic/viewform',
      });
    return json(200, {});
  }) as typeof fetch;
  const dir = await mkdtemp(join(tmpdir(), 'step-forms-'));
  const service = new GoogleService({
    dataRoot: dir,
    clientId: CLIENT,
    clientSecret: 'synthetic-secret',
    redirectUri: 'https://example.test/api/google/callback',
    tokenKey: Buffer.alloc(32, 7),
    audit: () => {},
    fetch: fetcher,
  });
  const begin = service.begin('u1', 'alice@step.example', ['drive']);
  await service.callback(
    new URLSearchParams({ state: new URL(begin.url).searchParams.get('state')!, code: 'c1' }),
  );
  return { service, calls, done: () => rm(dir, { recursive: true, force: true }) };
}

test('making a form uses the Drive permission staff already give, and stays out of read-only runs', () => {
  const names = (services: any[], readOnly = false) =>
    googleOperations({ account: 'a@step.example', services }, readOnly).map((o) => o.operation);
  const drive = names(['drive']);
  for (const op of ['forms.createForm', 'forms.get', 'forms.responses.list', 'forms.batchUpdate'])
    assert.ok(drive.includes(op), op);
  // The bare create makes an empty form nobody can open: only the whole one is offered.
  assert.ok(!drive.includes('forms.create'));
  assert.ok(!names(['drive'], true).includes('forms.createForm'));
  assert.ok(names(['drive'], true).includes('forms.responses.list'));
  assert.deepEqual(
    names(['drive-read']).filter((op) => op.startsWith('forms.')),
    ['forms.get'],
  );
  assert.match(
    googleInstructions({ account: 'a@step.example', services: ['drive'] }),
    /forms\.createForm[\s\S]*responderUri/,
  );
  assert.doesNotMatch(
    googleInstructions({ account: 'a@step.example', services: ['calendar'] }),
    /forms\.createForm/,
  );
  assert.doesNotMatch(
    googleInstructions({ account: 'a@step.example', services: ['drive'] }, Date.now(), true),
    /forms\.createForm/,
  );
});

test('the card lists every question and warns first when anyone with the link can answer', () => {
  const card = formatGoogleWriteConfirmation('forms.createForm', undefined, RSVP).split('\n');
  assert.match(card[0], /^ยืนยันสร้างแบบฟอร์ม Google Forms/);
  assert.match(card[1], /⚠️.*คนนอกองค์กร.*ไม่ต้องเข้าสู่ระบบ/);
  const text = card.join('\n');
  assert.match(text, /ชื่อแบบฟอร์ม: ตอบรับงานสังเคราะห์/);
  assert.match(text, /1\. ชื่อหน่วยงาน \(ตอบสั้น, บังคับ\)/);
  assert.match(text, /2\. เข้าร่วมหรือไม่ \(เลือกหนึ่งข้อ, บังคับ\): เข้าร่วม \/ ไม่สะดวก/);
  assert.match(text, /5\. วันที่มาถึง \(วันที่\)/);
  const inside = formatGoogleWriteConfirmation('forms.createForm', undefined, {
    ...RSVP,
    audience: 'organization',
  });
  assert.doesNotMatch(inside, /⚠️/);
  assert.match(inside, /คนในองค์กร.*เก็บอีเมลผู้ตอบ/);
});

test('a form that Google would refuse is refused before the card', () => {
  assert.equal(cloudGoogleInvocation(request()).write, true);
  const question = RSVP.questions[1];
  for (const body of [
    { ...RSVP, audience: undefined },
    { ...RSVP, audience: 'public' },
    { ...RSVP, title: '' },
    { ...RSVP, questions: [] },
    { ...RSVP, questions: Array(51).fill(RSVP.questions[0]) },
    { ...RSVP, questions: [{ title: 'สองบรรทัด\nในข้อเดียว', type: 'short' }] },
    { ...RSVP, questions: [{ title: 'ไฟล์', type: 'file' }] },
    { ...RSVP, questions: [{ ...question, options: undefined }] },
    { ...RSVP, questions: [{ ...question, options: ['ซ้ำ', 'ซ้ำ'] }] },
    { ...RSVP, questions: [{ title: 'ชื่อ', type: 'short', options: ['ก', 'ข'] }] },
    { ...RSVP, extra: 1 },
  ])
    assert.throws(() => cloudGoogleInvocation(request(body)), /INVALID_GOOGLE_INPUT/, JSON.stringify(body));
  assert.notEqual(
    cloudGoogleInvocation(request()).digest,
    cloudGoogleInvocation(request({ ...RSVP, audience: 'organization' })).digest,
  );
});

test('one confirmed write makes the form, fills it, publishes it and opens it to guests', async () => {
  const { service, calls, done } = await google();
  try {
    assert.deepEqual(await service.write('u1', request()), {
      formId: 'form_1',
      responderUri: 'https://docs.google.com/forms/d/e/synthetic/viewform',
      editUrl: 'https://docs.google.com/forms/d/form_1/edit',
    });
    assert.deepEqual(
      calls.map((c) => c.method + ' ' + c.url),
      [
        'POST https://forms.googleapis.com/v1/forms',
        'POST https://forms.googleapis.com/v1/forms/form_1:batchUpdate',
        'POST https://forms.googleapis.com/v1/forms/form_1:setPublishSettings',
        'POST https://www.googleapis.com/drive/v3/files/form_1/permissions?supportsAllDrives=true&fields=id',
      ],
    );
    // Google takes only the titles when a form is made.
    assert.deepEqual(calls[0].body, { info: { title: RSVP.title, documentTitle: RSVP.title } });
    const { requests } = calls[1].body;
    assert.deepEqual(requests[0], {
      updateSettings: {
        settings: { emailCollectionType: 'DO_NOT_COLLECT' },
        updateMask: 'emailCollectionType',
      },
    });
    assert.deepEqual(requests[1], {
      updateFormInfo: { info: { description: RSVP.description }, updateMask: 'description' },
    });
    const items = requests.slice(2).map((r: any) => r.createItem);
    assert.deepEqual(
      items.map((i: any) => i.location.index),
      [0, 1, 2, 3, 4],
    );
    assert.deepEqual(
      items.map((i: any) => i.item.questionItem.question),
      [
        { required: true, textQuestion: { paragraph: false } },
        {
          required: true,
          choiceQuestion: { type: 'RADIO', options: [{ value: 'เข้าร่วม' }, { value: 'ไม่สะดวก' }] },
        },
        { required: false, textQuestion: { paragraph: true } },
        {
          required: false,
          choiceQuestion: { type: 'CHECKBOX', options: [{ value: 'เช้า' }, { value: 'บ่าย' }] },
        },
        { required: false, dateQuestion: { includeYear: true, includeTime: false } },
      ],
    );
    assert.deepEqual(calls[2].body, {
      publishSettings: { publishState: { isPublished: true, isAcceptingResponses: true } },
    });
    assert.deepEqual(calls[3].body, { type: 'anyone', role: 'reader', view: 'published' });
  } finally {
    await done();
  }
});

test('a form for the organization opens to its own domain and records who answered', async () => {
  const { service, calls, done } = await google();
  try {
    await service.write('u1', request({ ...RSVP, audience: 'organization' }));
    assert.equal(calls[1].body.requests[0].updateSettings.settings.emailCollectionType, 'VERIFIED');
    assert.deepEqual(calls[3].body, {
      type: 'domain',
      domain: 'step.example',
      role: 'reader',
      view: 'published',
    });
  } finally {
    await done();
  }
});

test('once the form exists a later refusal is reported with its links, so no second form is made', async () => {
  for (const [url, step] of [
    [/:batchUpdate$/, 'questions'],
    [/:setPublishSettings$/, 'publish'],
    [/\/permissions\?/, 'access'],
  ] as const) {
    const { service, calls, done } = await google({ url, status: 403 });
    try {
      const made = (await service.write('u1', request())) as Record<string, unknown>;
      assert.equal(made.incomplete, step);
      assert.equal(made.responderUri, undefined);
      assert.equal(made.formId, 'form_1');
      assert.match(String(made.editUrl), /form_1\/edit$/);
      assert.match(calls.at(-1)!.url, url, 'nothing is tried after the refused step');
    } finally {
      await done();
    }
  }
});

test('an API the organization has not turned on is named, for making a form and for reading one', async () => {
  const { service, done } = await google({
    url: /^https:\/\/forms\.googleapis\.com/,
    status: 403,
    message: 'Google Forms API has not been used in project 0 before or it is disabled.',
  });
  try {
    await assert.rejects(service.write('u1', request()), { code: 'GOOGLE_FORMS_API_OFF' });
    await assert.rejects(service.read('u1', { operation: 'forms.get', params: { formId: 'form_1' } }), {
      code: 'GOOGLE_FORMS_API_OFF',
    });
  } finally {
    await done();
  }
});

const LINK = 'https://docs.google.com/forms/d/e/public-2/viewform';
/** Two forms this app made; the second is the one in the letter, with its answers on two pages. */
const madeForms = (url: URL) => {
  if (url.pathname === '/drive/v3/files') return { files: [{ id: 'form_1' }, { id: 'form_2' }] };
  const form = /^\/v1\/forms\/form_(\d)$/.exec(url.pathname);
  if (form)
    return {
      formId: 'form_' + form[1],
      info: { title: 'ตอบรับงานสังเคราะห์' },
      responderUri: `https://docs.google.com/forms/d/e/public-${form[1]}/viewform`,
      items: [
        { title: 'ชื่อ', questionItem: { question: { questionId: 'q1', textQuestion: {} } } },
        { title: 'หัวข้อคั่น', textItem: {} },
        {
          title: 'จะมาร่วมไหม',
          questionItem: {
            question: {
              questionId: 'q2',
              choiceQuestion: { type: 'RADIO', options: [{ value: 'มาร่วม' }, { isOther: true }] },
            },
          },
        },
      ],
    };
  if (url.pathname !== '/v1/forms/form_2/responses') return undefined;
  const response = (name: string, at: string) => ({
    responseId: name,
    lastSubmittedTime: at,
    answers: {
      q1: { questionId: 'q1', textAnswers: { answers: [{ value: name }] } },
      q2: { questionId: 'q2', textAnswers: { answers: [{ value: 'มาร่วม' }] } },
    },
  });
  return url.searchParams.get('pageToken')
    ? { responses: [response('คนแรก', '2027-01-01T00:00:00Z')] }
    : { responses: [response('คนหลัง', '2027-01-02T00:00:00Z')], nextPageToken: 'p2' };
};

test('the answers to a form are found from the link on the letter, oldest first', async () => {
  const { service, calls, done } = await google(undefined, madeForms);
  try {
    assert.deepEqual(await service.formAnswers('u1', LINK), {
      questions: [
        { id: 'q1', title: 'ชื่อ' },
        { id: 'q2', title: 'จะมาร่วมไหม', options: ['มาร่วม'] },
      ],
      answers: [
        { at: '2027-01-01T00:00:00Z', values: { q1: 'คนแรก', q2: 'มาร่วม' } },
        { at: '2027-01-02T00:00:00Z', values: { q1: 'คนหลัง', q2: 'มาร่วม' } },
      ],
      more: false,
    });
    assert.ok(calls.every((c) => c.method === 'GET'));
    // The link for editing names the form itself, so nothing has to be looked up.
    calls.length = 0;
    await service.formAnswers('u1', 'https://docs.google.com/forms/d/form_2/edit');
    assert.ok(calls.every((c) => !c.url.includes('/drive/')));
  } finally {
    await done();
  }
});

test('a link that is not one of the person’s own forms is said to be so, and no other site is asked', async () => {
  const { service, calls, done } = await google(undefined, madeForms);
  try {
    for (const link of ['https://docs.google.com/forms/d/e/someone-else/viewform', 'https://forms.gle/abc'])
      await assert.rejects(service.formAnswers('u1', link), { code: 'GOOGLE_FORM_NOT_FOUND' });
    calls.length = 0;
    for (const link of [
      'https://example.org/forms/d/e/public-2/viewform',
      'http://docs.google.com/forms/d/x',
      'x',
    ])
      await assert.rejects(service.formAnswers('u1', link), { code: 'INVALID_INPUT' });
    assert.deepEqual(calls, []);
  } finally {
    await done();
  }
});

test('a refusal while looking for the form is reported as itself, not as a missing form', async () => {
  const { service, done } = await google({ url: /forms\/form_2\?/, status: 500 }, madeForms);
  try {
    await assert.rejects(service.formAnswers('u1', LINK), { code: 'GOOGLE_SERVICE_ERROR' });
  } finally {
    await done();
  }
});
