import { useState } from 'react';
import type { DocumentRecord } from '../../packages/harness-core/src/contracts.ts';
import { officeFileKind } from './chat-file-links.ts';
import { AppWindow, Download, Eye, FileText, Play, Table } from './icons.tsx';
import { saveBlob, type Host } from './host.ts';

const KIND_LABEL = {
  word: 'Word',
  pdf: 'PDF',
  slides: 'PowerPoint',
  sheet: 'Excel',
  web: 'หน้าเว็บ',
} as const;

/** Where a Workspace file is stored: its synced record when there is one, else the Workspace folder by name. */
export function workspaceFilePath(
  fileName: string,
  workspaceId?: string,
  documents?: readonly DocumentRecord[],
): string | null {
  const scoped = /^ws_[0-9a-f]{32}$/.test(workspaceId || '');
  const paths = new Set(
    (documents ?? [])
      .filter(
        (d) =>
          d.object_path &&
          d.name === fileName &&
          (scoped
            ? d.object_path.startsWith(workspaceId + '/')
            : !workspaceId || d.workspace_id === workspaceId),
      )
      .map((d) => d.object_path!),
  );
  if (paths.size === 1) return [...paths][0];
  if (paths.size > 1) return null;
  return workspaceId ? `${workspaceId}/${encodeURIComponent(fileName)}` : null;
}

/** A file the AI made, in the answer: its name and kind, open it beside the chat or download it. */
export function WorkspaceFileCard({
  host,
  workspaceId,
  documents,
  fileName,
  onPreviewFile,
}: {
  host: Host;
  workspaceId?: string;
  documents?: readonly DocumentRecord[];
  fileName: string;
  onPreviewFile?: (fileName: string) => void;
}) {
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const kind = officeFileKind(fileName);
  const path = workspaceFilePath(fileName, workspaceId, documents);
  const Icon = kind === 'sheet' ? Table : kind === 'web' ? AppWindow : FileText;
  const OpenIcon = kind === 'web' ? Play : Eye;
  const openLabel = kind === 'web' ? 'เปิดลอง' : 'เปิดดู';
  const download = async () => {
    if (!path || state === 'busy') return;
    setState('busy');
    try {
      saveBlob(await host.download(path), fileName);
      setState('idle');
    } catch {
      setState('failed');
    }
  };
  return (
    <div className={`workspace-file-card kind-${kind}`}>
      <span className="workspace-file-icon" aria-hidden="true">
        <Icon size={20} />
      </span>
      <span className="workspace-file-name">
        <strong>{fileName}</strong>
        <small className="muted">
          {state === 'failed' ? 'ดาวน์โหลดไม่สำเร็จ ลองใหม่ หรือเปิดที่หน้า เอกสาร' : KIND_LABEL[kind]}
        </small>
      </span>
      {onPreviewFile && (
        <button
          type="button"
          className="icon-button"
          aria-label={`${openLabel} ${fileName}`}
          title={openLabel}
          onClick={() => onPreviewFile(fileName)}
        >
          <OpenIcon size={17} />
        </button>
      )}
      <button
        type="button"
        className="icon-button"
        aria-label={`ดาวน์โหลด ${fileName}`}
        title="ดาวน์โหลด"
        disabled={!path || state === 'busy'}
        onClick={() => void download()}
      >
        <Download size={17} />
      </button>
    </div>
  );
}
