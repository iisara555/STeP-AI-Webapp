// Google Workspace services and operations for Cloud Workspace: reads run directly when connected, and writes/edits
// are validated against bounded schemas and require per-action user confirmation before execution (ADR 0002).
import { createHash } from 'node:crypto';
import {
  googleOperationCatalog,
  googleInvocation,
  type GoogleOperation,
  type GoogleRequest,
} from '../../harness/desktop/electron/google-operations.ts';
import { googleExact, googleId, googleText } from '../../harness/desktop/electron/google-validation.ts';
import { CREATE_FORM, newForm } from './google-forms.ts';
import { CALENDAR_PAGE_SETTINGS } from './google-calendar.ts';

/** Each Google Workspace service a Cloud Workspace user can connect (read and write remain separate choices). */
export const CLOUD_GOOGLE_SERVICES = {
  'calendar-read': ['calendar.calendarlist.readonly', 'calendar.events.readonly'],
  calendar: ['calendar.calendarlist.readonly', 'calendar.events'],
  'tasks-read': ['tasks.readonly'],
  tasks: ['tasks'],
  'gmail-read': ['gmail.readonly'],
  'gmail-draft': ['gmail.compose'],
  'gmail-send': ['gmail.send'],
  'drive-read': ['drive.readonly'],
  drive: ['drive.file', 'documents', 'spreadsheets', 'presentations'],
  /** Desktop's `appscript`: write code, versions and deployments of the person's own Apps Script projects. */
  'apps-script': ['script.projects', 'script.deployments', 'script.processes'],
} as const;
export type CloudGoogleService = keyof typeof CLOUD_GOOGLE_SERVICES;

/** Read-only service mapping retained for existing callers/tests. */
export const GOOGLE_READS: Record<string, CloudGoogleService> = {
  'calendar.list': 'calendar-read',
  'calendar.events': 'calendar-read',
  'tasks.lists': 'tasks-read',
  'tasks.list': 'tasks-read',
  'gmail.list': 'gmail-read',
  'gmail.get': 'gmail-read',
  'gmail.threads.list': 'gmail-read',
  'gmail.threads.get': 'gmail-read',
  'gmail.labels.list': 'gmail-read',
  'gmail.drafts.list': 'gmail-read',
  'gmail.drafts.get': 'gmail-read',
  'drive.list': 'drive-read',
  'drive.get': 'drive-read',
  'drive.getText': 'drive-read',
  'docs.get': 'drive-read',
  'sheets.get': 'drive-read',
  'sheets.values.get': 'drive-read',
  'sheets.values.batchGet': 'drive-read',
  'slides.get': 'drive-read',
  'slides.pages.get': 'drive-read',
  'forms.get': 'drive-read',
  // Answers need the wider Drive choice: Google gives them only for forms this app made.
  'forms.responses.list': 'drive',
  'forms.responses.get': 'drive',
  // Apps Script (no read-only choice: one service, reads run without a card like every other read)
  'appscript.projects.get': 'apps-script',
  'appscript.projects.getContent': 'apps-script',
  'appscript.versions.list': 'apps-script',
  'appscript.versions.get': 'apps-script',
  'appscript.deployments.list': 'apps-script',
  'appscript.deployments.get': 'apps-script',
  'appscript.processes.list': 'apps-script',
};

/** Services that permit each supported Cloud Workspace Google operation (reads and writes). */
export const GOOGLE_OPERATION_SERVICES: Record<string, readonly CloudGoogleService[]> = {
  // Calendar
  'calendar.list': ['calendar-read', 'calendar'],
  'calendar.events': ['calendar-read', 'calendar'],
  'calendar.createEvent': ['calendar'],
  'calendar.updateEvent': ['calendar'],
  'calendar.deleteEvent': ['calendar'],
  // Tasks
  'tasks.lists': ['tasks-read', 'tasks'],
  'tasks.list': ['tasks-read', 'tasks'],
  'tasks.create': ['tasks'],
  'tasks.update': ['tasks'],
  'tasks.complete': ['tasks'],
  'tasks.delete': ['tasks'],
  // Gmail
  'gmail.list': ['gmail-read'],
  'gmail.get': ['gmail-read'],
  'gmail.threads.list': ['gmail-read'],
  'gmail.threads.get': ['gmail-read'],
  'gmail.labels.list': ['gmail-read'],
  'gmail.drafts.list': ['gmail-read', 'gmail-draft'],
  'gmail.drafts.get': ['gmail-read', 'gmail-draft'],
  'gmail.draft': ['gmail-draft'],
  'gmail.drafts.update': ['gmail-draft'],
  'gmail.drafts.delete': ['gmail-draft'],
  'gmail.send': ['gmail-send'],
  // Drive, Docs, Sheets, Slides
  'drive.list': ['drive-read', 'drive'],
  'drive.get': ['drive-read', 'drive'],
  'drive.getText': ['drive-read', 'drive'],
  'docs.get': ['drive-read', 'drive'],
  'sheets.get': ['drive-read', 'drive'],
  'sheets.values.get': ['drive-read', 'drive'],
  'sheets.values.batchGet': ['drive-read', 'drive'],
  'slides.get': ['drive-read', 'drive'],
  'slides.pages.get': ['drive-read', 'drive'],
  'drive.createFolder': ['drive'],
  'drive.copy': ['drive'],
  'drive.update': ['drive'],
  'drive.uploadText': ['drive'],
  'docs.create': ['drive'],
  'docs.appendText': ['drive'],
  'docs.batchUpdate': ['drive'],
  'sheets.create': ['drive'],
  'sheets.values.update': ['drive'],
  'sheets.values.batchUpdate': ['drive'],
  'sheets.values.append': ['drive'],
  'sheets.values.clear': ['drive'],
  'sheets.values.batchClear': ['drive'],
  'sheets.batchUpdate': ['drive'],
  'sheets.sheets.copyTo': ['drive'],
  'slides.create': ['drive'],
  'slides.appendTextSlide': ['drive'],
  'slides.batchUpdate': ['drive'],
  // Forms (google-forms.ts). Desktop's forms.create is left out: alone it makes an empty form nobody can open.
  'forms.get': ['drive-read', 'drive'],
  'forms.responses.list': ['drive'],
  'forms.responses.get': ['drive'],
  [CREATE_FORM]: ['drive'],
  'forms.batchUpdate': ['drive'],
  'forms.setPublishSettings': ['drive'],
  // Apps Script, Desktop's operations (google-extended-operations.ts). appscript.run is left out: it needs the script's
  // own Cloud project and broad Drive scopes, so staff run a script in its editor or by its trigger instead.
  'appscript.projects.get': ['apps-script'],
  'appscript.projects.getContent': ['apps-script'],
  'appscript.versions.list': ['apps-script'],
  'appscript.versions.get': ['apps-script'],
  'appscript.deployments.list': ['apps-script'],
  'appscript.deployments.get': ['apps-script'],
  'appscript.processes.list': ['apps-script'],
  'appscript.projects.create': ['apps-script'],
  'appscript.projects.updateContent': ['apps-script'],
  'appscript.versions.create': ['apps-script'],
  'appscript.deployments.create': ['apps-script'],
  'appscript.deployments.update': ['apps-script'],
  'appscript.deployments.delete': ['apps-script'],
};

export const EXTRA_GOOGLE_CATALOG: { operation: string; params: string[]; body: string[]; write: boolean }[] =
  [
    {
      operation: 'calendar.updateEvent',
      params: ['calendarId', 'eventId'],
      body: [
        'summary?',
        'text?',
        'start? (RFC3339 with offset or Z)',
        'end? (RFC3339 with offset or Z)',
        'attendees? (email array)',
      ],
      write: true,
    },
    {
      operation: 'calendar.deleteEvent',
      params: ['calendarId', 'eventId'],
      body: [],
      write: true,
    },
    {
      operation: 'tasks.update',
      params: ['tasklistId', 'taskId'],
      body: ['title?', 'text?', 'status? (needsAction|completed)', 'due? (RFC3339 with offset or Z)'],
      write: true,
    },
    {
      operation: 'tasks.delete',
      params: ['tasklistId', 'taskId'],
      body: [],
      write: true,
    },
    {
      operation: CREATE_FORM,
      params: [],
      body: [
        'title',
        'description?',
        'audience (anyone|organization)',
        'questions ([{title, type: short|long|choice|checkboxes|dropdown|date|time, required?, options?}])',
      ],
      write: true,
    },
  ];

export type CloudGoogleRequest = {
  operation: string;
  params?: Record<string, any>;
  body?: Record<string, any>;
};

const SCOPE_PREFIX = 'https://www.googleapis.com/auth/';
const validOffsetInstant = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 50 &&
  Number.isFinite(Date.parse(value)) &&
  /(Z|[+-]\d{2}:\d{2})$/.test(value);

const optionalBoundedText = (value: unknown, max = 20000) => {
  if (typeof value !== 'string' || value.length > max || value.includes('\0'))
    throw new Error('INVALID_GOOGLE_INPUT');
  return value;
};

export function isWriteGoogleOperation(operation: string): boolean {
  if (EXTRA_GOOGLE_CATALOG.some((op) => op.operation === operation)) return true;
  const spec = googleOperationCatalog.find((op) => op.operation === operation);
  if (!spec) return false;
  // Extra calendar/tasks edit operations are checked above; Desktop catalog writes always declare write body/action.
  if (operation in GOOGLE_READS) return false;
  return operation in GOOGLE_OPERATION_SERVICES;
}

export function cloudGoogleInvocation(request: CloudGoogleRequest) {
  googleExact(request, ['operation', 'params', 'body']);
  const p = request.params || {};
  const b = request.body || {};

  if (request.operation === 'calendar.events' && (p.calendarShape !== undefined || p.query !== undefined)) {
    const { calendarShape, query, ...params } = p;
    if (calendarShape !== undefined && calendarShape !== 'overview' && calendarShape !== 'events')
      throw new Error('INVALID_GOOGLE_INPUT');
    const invocation = googleInvocation({ operation: 'calendar.events', params, body: b });
    const url = new URL(invocation.url);
    if (calendarShape) {
      const settings = CALENDAR_PAGE_SETTINGS[calendarShape as keyof typeof CALENDAR_PAGE_SETTINGS];
      url.searchParams.set('maxResults', settings.size);
      url.searchParams.set('fields', settings.fields);
    }
    if (query !== undefined) url.searchParams.set('q', googleText(query, 200));
    return { ...invocation, url: url.href };
  }

  if (request.operation === 'calendar.updateEvent') {
    googleExact(p, ['calendarId', 'eventId']);
    googleExact(b, ['summary', 'text', 'start', 'end', 'attendees']);
    if (!Object.keys(b).length) throw new Error('INVALID_GOOGLE_INPUT');
    if (b.start !== undefined && !validOffsetInstant(b.start)) throw new Error('INVALID_GOOGLE_INPUT');
    if (b.end !== undefined && !validOffsetInstant(b.end)) throw new Error('INVALID_GOOGLE_INPUT');
    if (b.start !== undefined && b.end !== undefined && Date.parse(b.end) <= Date.parse(b.start))
      throw new Error('INVALID_GOOGLE_INPUT');
    if (
      b.attendees !== undefined &&
      (!Array.isArray(b.attendees) ||
        b.attendees.length > 20 ||
        b.attendees.some(
          (v: unknown) => typeof v !== 'string' || !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(v),
        ))
    )
      throw new Error('INVALID_GOOGLE_INPUT');
    const url =
      'https://www.googleapis.com/calendar/v3/calendars/' +
      encodeURIComponent(googleText(p.calendarId, 254)) +
      '/events/' +
      googleId(p.eventId) +
      '?sendUpdates=all';
    const body: Record<string, unknown> = {
      ...(b.summary !== undefined ? { summary: googleText(b.summary, 200) } : {}),
      ...(b.text !== undefined ? { description: optionalBoundedText(b.text) } : {}),
      ...(b.start !== undefined ? { start: { dateTime: b.start } } : {}),
      ...(b.end !== undefined ? { end: { dateTime: b.end } } : {}),
      ...(b.attendees !== undefined ? { attendees: b.attendees.map((email: string) => ({ email })) } : {}),
    };
    return {
      operation: request.operation,
      url,
      method: 'PATCH',
      body,
      payload: undefined as string | undefined,
      contentType: undefined as string | undefined,
      scopes: [SCOPE_PREFIX + 'calendar.events'],
      write: true,
      digest: createHash('sha256')
        .update(JSON.stringify([request.operation, url, 'PATCH', body]))
        .digest('hex'),
    };
  }

  if (request.operation === 'calendar.deleteEvent') {
    googleExact(p, ['calendarId', 'eventId']);
    googleExact(b, []);
    const url =
      'https://www.googleapis.com/calendar/v3/calendars/' +
      encodeURIComponent(googleText(p.calendarId, 254)) +
      '/events/' +
      googleId(p.eventId) +
      '?sendUpdates=all';
    return {
      operation: request.operation,
      url,
      method: 'DELETE',
      body: undefined as Record<string, unknown> | undefined,
      payload: undefined as string | undefined,
      contentType: undefined as string | undefined,
      scopes: [SCOPE_PREFIX + 'calendar.events'],
      write: true,
      digest: createHash('sha256')
        .update(JSON.stringify([request.operation, url, 'DELETE']))
        .digest('hex'),
    };
  }

  if (request.operation === 'tasks.update') {
    googleExact(p, ['tasklistId', 'taskId']);
    googleExact(b, ['title', 'text', 'status', 'due']);
    if (!Object.keys(b).length) throw new Error('INVALID_GOOGLE_INPUT');
    if (b.status !== undefined && b.status !== 'needsAction' && b.status !== 'completed')
      throw new Error('INVALID_GOOGLE_INPUT');
    if (b.due !== undefined && !validOffsetInstant(b.due)) throw new Error('INVALID_GOOGLE_INPUT');
    const url =
      'https://tasks.googleapis.com/tasks/v1/lists/' +
      googleId(p.tasklistId) +
      '/tasks/' +
      googleId(p.taskId);
    const body: Record<string, unknown> = {
      ...(b.title !== undefined ? { title: googleText(b.title, 200) } : {}),
      ...(b.text !== undefined ? { notes: optionalBoundedText(b.text) } : {}),
      ...(b.status !== undefined ? { status: b.status } : {}),
      ...(b.due !== undefined ? { due: b.due } : {}),
    };
    return {
      operation: request.operation,
      url,
      method: 'PATCH',
      body,
      payload: undefined as string | undefined,
      contentType: undefined as string | undefined,
      scopes: [SCOPE_PREFIX + 'tasks'],
      write: true,
      digest: createHash('sha256')
        .update(JSON.stringify([request.operation, url, 'PATCH', body]))
        .digest('hex'),
    };
  }

  if (request.operation === 'tasks.delete') {
    googleExact(p, ['tasklistId', 'taskId']);
    googleExact(b, []);
    const url =
      'https://tasks.googleapis.com/tasks/v1/lists/' +
      googleId(p.tasklistId) +
      '/tasks/' +
      googleId(p.taskId);
    return {
      operation: request.operation,
      url,
      method: 'DELETE',
      body: undefined as Record<string, unknown> | undefined,
      payload: undefined as string | undefined,
      contentType: undefined as string | undefined,
      scopes: [SCOPE_PREFIX + 'tasks'],
      write: true,
      digest: createHash('sha256')
        .update(JSON.stringify([request.operation, url, 'DELETE']))
        .digest('hex'),
    };
  }

  if (request.operation === CREATE_FORM) {
    googleExact(p, []);
    const body = newForm(b) as Record<string, unknown>;
    return {
      operation: request.operation,
      // The first of the calls createForm makes; the Gateway runs the rest after it.
      url: 'https://forms.googleapis.com/v1/forms',
      method: 'POST',
      body,
      payload: undefined as string | undefined,
      contentType: undefined as string | undefined,
      scopes: [SCOPE_PREFIX + 'drive.file'],
      write: true,
      digest: createHash('sha256')
        .update(JSON.stringify([request.operation, body]))
        .digest('hex'),
    };
  }

  if (!GOOGLE_OPERATION_SERVICES[request.operation]) throw new Error('GOOGLE_OPERATION_UNSUPPORTED');
  return googleInvocation(request as GoogleRequest & { operation: GoogleOperation });
}
