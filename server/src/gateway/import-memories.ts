// Brings one person's memories from the Supabase web (:8443) into Cloud Workspace (:8444).
//
//   npm run gateway:import-memories -- --data <STEP_DATA_ROOT> --user g<google sub> --file memories.json
//
// memories.json is a JSON array of the person's own rows from Supabase `public.memories` (title, body, kind,
// expires_at, created_at), exported by the owner. Each row is checked as a new memory would be; duplicates and
// expired rows are skipped. Output is counts only: no titles or text. Run it while the Gateway is stopped, or for
// someone who is not using :8444 at that moment, since the Gateway does not re-read the file mid-write.
import { readFile } from 'node:fs/promises';
import { MemoryStore } from './memories.ts';

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  const value = index > 0 ? process.argv[index + 1] : undefined;
  if (!value) {
    console.error(`import-memories: ต้องระบุ --${name}`);
    process.exit(1);
  }
  return value;
}

const rows = JSON.parse(await readFile(option('file'), 'utf8'));
if (!Array.isArray(rows)) {
  console.error('import-memories: ไฟล์ต้องเป็นรายการ (JSON array)');
  process.exit(1);
}
const counts = await new MemoryStore(option('data')).importRows(option('user'), rows);
console.log(JSON.stringify({ ok: true, ...counts }));
