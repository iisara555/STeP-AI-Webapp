// Google Forms on the web: the AI writes the questions, the person confirms one card, and their own Google account ends
// up with a form that is ready to send. Google needs four calls for that (a form made through the API starts empty,
// unpublished and closed to everyone), so the Gateway does them as one write instead of asking four times.
// The Forms API accepts `drive.file` for forms this app made, so staff give no new permission.
// https://developers.google.com/workspace/forms/api/guides/create-form-quiz
import { googleExact, googleText } from '../../harness/desktop/electron/google-validation.ts';

const FORMS = 'https://forms.googleapis.com/v1/forms';
export const CREATE_FORM = 'forms.createForm';

const TYPES = {
  short: { label: 'ตอบสั้น', question: () => ({ textQuestion: { paragraph: false } }) },
  long: { label: 'ตอบยาว', question: () => ({ textQuestion: { paragraph: true } }) },
  choice: { label: 'เลือกหนึ่งข้อ', choices: 'RADIO' },
  checkboxes: { label: 'เลือกได้หลายข้อ', choices: 'CHECKBOX' },
  dropdown: { label: 'เลือกจากรายการ', choices: 'DROP_DOWN' },
  date: { label: 'วันที่', question: () => ({ dateQuestion: { includeYear: true, includeTime: false } }) },
  time: { label: 'เวลา', question: () => ({ timeQuestion: { duration: false } }) },
} as const;
type QuestionType = keyof typeof TYPES;
type Question = { title: string; type: QuestionType; required: boolean; options?: string[] };
export type NewForm = {
  title: string;
  description?: string;
  audience: 'anyone' | 'organization';
  questions: Question[];
};

const invalid = () => new Error('INVALID_GOOGLE_INPUT');
/** Google refuses a line break in the text it displays. */
const line = (value: unknown, max: number) => {
  const text = googleText(value, max).trim();
  if (/[\r\n]/.test(text)) throw invalid();
  return text;
};

/** The whole form checked before the card, so nobody confirms one Google would then refuse halfway. */
export function newForm(body: unknown): NewForm {
  googleExact(body, ['title', 'description', 'audience', 'questions']);
  const b = body as Record<string, unknown>;
  if (b.audience !== 'anyone' && b.audience !== 'organization') throw invalid();
  if (!Array.isArray(b.questions) || !b.questions.length || b.questions.length > 50) throw invalid();
  return {
    title: line(b.title, 200),
    ...(b.description ? { description: googleText(b.description, 4000) } : {}),
    audience: b.audience,
    questions: b.questions.map((question: unknown): Question => {
      googleExact(question, ['title', 'type', 'required', 'options']);
      const { title, type, required, options } = question as Record<string, unknown>;
      if (typeof type !== 'string' || !Object.hasOwn(TYPES, type)) throw invalid();
      if (required !== undefined && typeof required !== 'boolean') throw invalid();
      const kept = { title: line(title, 300), type: type as QuestionType, required: required === true };
      if (!('choices' in TYPES[kept.type])) {
        if (options !== undefined) throw invalid();
        return kept;
      }
      if (!Array.isArray(options) || options.length < 2 || options.length > 50) throw invalid();
      const values = options.map((option) => line(option, 200));
      if (new Set(values).size !== values.length) throw invalid();
      return { ...kept, options: values };
    }),
  };
}

function formRequests(form: NewForm) {
  return [
    {
      updateSettings: {
        // Collecting a verified email makes everyone sign in, which guests from outside may not be able to do.
        settings: { emailCollectionType: form.audience === 'anyone' ? 'DO_NOT_COLLECT' : 'VERIFIED' },
        updateMask: 'emailCollectionType',
      },
    },
    ...(form.description
      ? [{ updateFormInfo: { info: { description: form.description }, updateMask: 'description' } }]
      : []),
    ...form.questions.map(({ title, type, required, options }, index) => {
      const kind = TYPES[type];
      const answer =
        'choices' in kind
          ? { choiceQuestion: { type: kind.choices, options: options!.map((value) => ({ value })) } }
          : kind.question();
      return {
        createItem: {
          item: { title, questionItem: { question: { required, ...answer } } },
          location: { index },
        },
      };
    }),
  ];
}

export type FormStep = 'questions' | 'publish' | 'access';
export function incompleteForm(data: unknown): FormStep | undefined {
  const step = (data as { incomplete?: unknown } | null)?.incomplete;
  return step === 'questions' || step === 'publish' || step === 'access' ? step : undefined;
}
/**
 * Makes the form, fills it, publishes it and opens it to its audience. Once it exists nothing throws: a refused step is
 * reported with the form's links, because running the whole write again would make a second form.
 */
export async function createForm(
  form: NewForm,
  domain: string,
  post: (url: string, body: unknown) => Promise<unknown>,
) {
  const made = (await post(FORMS, { info: { title: form.title, documentTitle: form.title } })) as {
    formId?: unknown;
    responderUri?: unknown;
  };
  if (typeof made.formId !== 'string' || !/^[\w-]{1,200}$/.test(made.formId))
    throw new Error('GOOGLE_SERVICE_ERROR');
  const id = made.formId;
  const result = {
    formId: id,
    responderUri: made.responderUri,
    editUrl: `https://docs.google.com/forms/d/${id}/edit`,
  };
  const steps: [FormStep, string, unknown][] = [
    ['questions', `${FORMS}/${id}:batchUpdate`, { requests: formRequests(form) }],
    [
      'publish',
      `${FORMS}/${id}:setPublishSettings`,
      { publishSettings: { publishState: { isPublished: true, isAcceptingResponses: true } } },
    ],
    [
      'access',
      `https://www.googleapis.com/drive/v3/files/${id}/permissions?supportsAllDrives=true&fields=id`,
      {
        ...(form.audience === 'anyone' ? { type: 'anyone' } : { type: 'domain', domain }),
        role: 'reader',
        view: 'published',
      },
    ],
  ];
  for (const [step, url, body] of steps) {
    try {
      await post(url, body);
    } catch {
      return { formId: id, editUrl: result.editUrl, incomplete: step };
    }
  }
  return result;
}

/** The confirmation card: who can answer first, then every question as it will be asked. */
export function formCardDetails(body: unknown): string[] {
  const form = newForm(body);
  return [
    form.audience === 'anyone'
      ? '⚠️ ทุกคนที่มีลิงก์ตอบได้ รวมคนนอกองค์กร ไม่ต้องเข้าสู่ระบบ'
      : 'เฉพาะคนในองค์กรตอบได้ ต้องเข้าสู่ระบบ Google และเก็บอีเมลผู้ตอบ',
    `ชื่อแบบฟอร์ม: ${form.title}`,
    ...(form.description ? [`คำชี้แจง: ${form.description}`] : []),
    'เปิดรับคำตอบทันที คำถามมีดังนี้',
    ...form.questions.map(
      ({ title, type, required, options }, index) =>
        `${index + 1}. ${title} (${TYPES[type].label}${required ? ', บังคับ' : ''})` +
        (options ? `: ${options.join(' / ')}` : ''),
    ),
  ];
}

/** What the page that fills the invitation register needs of a form (web/src/form-answers.ts). */
export type FormAnswers = {
  questions: { id: string; title: string; options?: string[] }[];
  /** Oldest first. */
  answers: { at: string; email?: string; values: Record<string, string> }[];
  more: boolean;
};
const ANSWER_PAGES = 5;
const FORM_FIELDS =
  'responderUri,items(title,questionItem(question(questionId,choiceQuestion(options(value)))))';
type GoogleForm = {
  responderUri?: string;
  items?: {
    title?: string;
    questionItem?: {
      question?: { questionId?: string; choiceQuestion?: { options?: { value?: string }[] } };
    };
  }[];
};
type GoogleAnswers = {
  nextPageToken?: string;
  responses?: {
    lastSubmittedTime?: string;
    respondentEmail?: string;
    answers?: Record<string, { textAnswers?: { answers?: { value?: string }[] } }>;
  }[];
};

/** The link guests open holds a public id that Google does not turn into the form's own, so that one is looked up. */
function formLink(link: string): { formId?: string; publicId?: string } {
  const url = URL.canParse(link) ? new URL(link) : undefined;
  if (url?.protocol !== 'https:' || !['docs.google.com', 'forms.gle'].includes(url.hostname))
    throw new Error('INVALID_INPUT');
  const [, open, id] = /^\/forms\/(?:u\/\d+\/)?d\/(e\/)?([\w-]{1,200})(?:\/|$)/.exec(url.pathname) ?? [];
  return open ? { publicId: id } : { formId: url.hostname === 'docs.google.com' ? id : undefined };
}

/** Every answer to the form behind the link on a letter, for the person whose Google account made that form. */
export async function formAnswers(
  link: string,
  get: (url: string) => Promise<unknown>,
): Promise<FormAnswers> {
  const { formId, publicId } = formLink(link);
  const read = async (id: string) => ({
    id,
    form: (await get(
      `${FORMS}/${encodeURIComponent(id)}?fields=${encodeURIComponent(FORM_FIELDS)}`,
    )) as GoogleForm,
  });
  let found = formId ? await read(formId) : undefined;
  if (publicId) {
    const query = new URLSearchParams({
      q: "mimeType='application/vnd.google-apps.form' and 'me' in owners and trashed=false",
      orderBy: 'createdTime desc',
      pageSize: '100',
      fields: 'files(id)',
    });
    const { files = [] } = (await get('https://www.googleapis.com/drive/v3/files?' + query)) as {
      files?: { id: string }[];
    };
    let refused: unknown;
    for (let at = 0; at < files.length && !found; at += 10) {
      const forms = await Promise.all(
        files.slice(at, at + 10).map((file) =>
          read(file.id).catch((error: unknown) => {
            refused ??= error;
            return undefined;
          }),
        ),
      );
      found = forms.find((made) => made?.form.responderUri?.includes(`/d/e/${publicId}/`));
    }
    if (!found && refused) throw refused;
  }
  if (!found) throw new Error('GOOGLE_FORM_NOT_FOUND');

  const questions = (found.form.items ?? []).flatMap(({ title = '', questionItem }) => {
    const { questionId, choiceQuestion } = questionItem?.question ?? {};
    if (!questionId) return [];
    const options = choiceQuestion?.options?.flatMap(({ value }) => (value ? [value] : []));
    return [{ id: questionId, title, ...(options ? { options } : {}) }];
  });
  const answers: FormAnswers['answers'] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < ANSWER_PAGES; page++) {
    const query = new URLSearchParams({ pageSize: '200', ...(pageToken ? { pageToken } : {}) });
    const reply = (await get(`${FORMS}/${encodeURIComponent(found.id)}/responses?${query}`)) as GoogleAnswers;
    for (const response of reply.responses ?? [])
      answers.push({
        at: response.lastSubmittedTime ?? '',
        ...(response.respondentEmail ? { email: response.respondentEmail } : {}),
        values: Object.fromEntries(
          Object.entries(response.answers ?? {}).map(([id, { textAnswers }]) => [
            id,
            (textAnswers?.answers ?? [])
              .map(({ value = '' }) => value)
              .join(', ')
              .slice(0, 500),
          ]),
        ),
      });
    pageToken = reply.nextPageToken;
    if (!pageToken) break;
  }
  return {
    questions,
    answers: answers.sort((a, b) => a.at.localeCompare(b.at)),
    more: Boolean(pageToken),
  };
}

/** Google's 403 when the organization's Cloud project never enabled the Forms API. */
export const formsApiOff = (text: string) =>
  /Forms API/i.test(text) && /(has not been used|disabled|not enabled)/i.test(text);

export const GOOGLE_FORMS_NOTES: Record<string, string> = {
  GOOGLE_FORM_INCOMPLETE:
    'สร้างแบบฟอร์มนี้ไว้แล้วแต่ตั้งค่าไม่ครบ ใช้ลิงก์แก้ไขที่ได้รับก่อนหน้า หรือเปิดแบบฟอร์มเดิมใน Google Drive อย่าสร้างซ้ำ',
  GOOGLE_FORMS_API_OFF:
    'ผู้ดูแลระบบยังไม่เปิด Google Forms API ในโปรเจกต์ Google Cloud ขององค์กร ให้ผู้ใช้แจ้งผู้ดูแล ผู้ใช้แก้เองไม่ได้ ยังไม่มีอะไรเปลี่ยนใน Google',
};

/** For the AI, only where the person allowed writing to Drive in this run. */
export const FORMS_INSTRUCTIONS = `
- Google Forms (RSVP, registration, surveys): forms.createForm makes, publishes and opens a finished form behind one card: {"tool":"google_workspace","input":"forms.createForm","args":{"body":{"title":"…","description":"…","audience":"anyone","questions":[{"title":"ชื่อผู้เข้าร่วม","type":"short","required":true},{"title":"เข้าร่วมหรือไม่","type":"choice","required":true,"options":["เข้าร่วม","ไม่สะดวก"]}]}}}. type: short|long|choice|checkboxes|dropdown|date|time; options only for the three choice types. audience "anyone" for guests outside the organization, "organization" for staff only; ask if unclear. Ask only for data the event needs, never ID card numbers or health details unless the employee asks for them.
  * Give the employee data.responderUri as the answer link and data.editUrl to edit. For an invitation letter tell them to paste responderUri into "ลิงก์ตอบรับเข้าร่วมงาน" (in the letter's form, or "ผู้รับและ QR" on the draft), which prints it as a QR code. If data.incomplete is set the form exists but that step (questions, publish or access) was refused: say so, give editUrl to finish by hand, never create another form.
  * Answers: forms.get for the question ids, then forms.responses.list with params.formId. Only forms made here can be read.`;
