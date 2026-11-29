// What a Cloud Workspace may read from a person's Google, shared by the Gateway (which holds the token and makes the
// reads) and the runtime's google_workspace tool (which only asks for them). Nothing here can send, change or share.

/** Each read-only service a person may allow, with the Google scopes it needs (under auth/). */
export const CLOUD_GOOGLE_SERVICES = {
  'calendar-read': ['calendar.calendarlist.readonly', 'calendar.events.readonly'],
  'tasks-read': ['tasks.readonly'],
  'gmail-read': ['gmail.readonly'],
  'drive-read': ['drive.readonly'],
} as const;
export type CloudGoogleService = keyof typeof CLOUD_GOOGLE_SERVICES;

/** Desktop's read operations (google-operations.ts), by the service that allows them. */
export const GOOGLE_READS: Record<string, CloudGoogleService> = {
  'calendar.list': 'calendar-read',
  'calendar.events': 'calendar-read',
  'tasks.lists': 'tasks-read',
  'tasks.list': 'tasks-read',
  'gmail.list': 'gmail-read',
  'gmail.get': 'gmail-read',
  'drive.list': 'drive-read',
  'docs.get': 'drive-read',
  'sheets.get': 'drive-read',
  'sheets.values.get': 'drive-read',
  'slides.get': 'drive-read',
};
