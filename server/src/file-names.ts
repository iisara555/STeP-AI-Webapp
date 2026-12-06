// One plain file name for a Workspace's files folder, shared by uploads (gateway/files.ts) and the AI's
// artifact_save (workspace-tools.ts) so that every file either writes shows in the web's file list.
import { extname } from 'node:path';

const MAX_NAME = 120;

/**
 * A name that is one plain file in one folder: no separators, `..`, control or invisible characters, no leading dot.
 * Unsafe characters become `_`, as the owner chose for imports; an empty result becomes `file`.
 */
export function safeFileName(raw: string): string {
  let name = raw
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '');
  if (name.includes('..')) name = name.replace(/\.{2,}/g, '.');
  const ext = extname(name);
  if (name.length > MAX_NAME) name = name.slice(0, MAX_NAME - ext.length).trimEnd() + ext;
  return name || 'file';
}
