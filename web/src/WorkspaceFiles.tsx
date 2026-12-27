import { useState } from 'react';
import type { DocumentRecord } from '../../packages/harness-core/src/contracts.ts';
import type { ViewProps } from './App.tsx';
import { isImageFileName } from './chat-images.ts';
import { bytes } from './components.tsx';
import { DeleteDocumentDialog } from './DeleteDocumentDialog.tsx';
import { FilePreviewPane } from './FilePreviewPane.tsx';
import { saveBlob } from './host.ts';
import { Download, Eye, FileText, Image as ImageIcon, Trash2 } from './icons.tsx';

export function WorkspaceFiles({
  host,
  data,
  tenant,
  workspaceId,
  fileWorkspaceId,
  requestedFileName,
  onClearRequestedFile,
  onAskFix,
  refresh,
  fail,
}: Pick<ViewProps, 'host' | 'data' | 'tenant' | 'refresh' | 'fail'> & {
  /** Puts a request to fix a web page in this chat's composer. */
  onAskFix?: (text: string) => void;
  workspaceId: string | null;
  fileWorkspaceId?: string;
  requestedFileName?: string | null;
  onClearRequestedFile?: () => void;
}) {
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<DocumentRecord | null>(null);
  const files = data.documents.filter(
    (file): file is DocumentRecord & { object_path: string } =>
      file.tenant_id === tenant &&
      file.owner_id === data.user.id &&
      file.workspace_id === workspaceId &&
      Boolean(file.object_path),
  );
  const requestedMatch = requestedFileName
    ? (files.find((file) => file.name === requestedFileName) ??
      data.documents.find(
        (file): file is DocumentRecord & { object_path: string } =>
          file.name === requestedFileName && Boolean(file.object_path),
      ) ??
      (fileWorkspaceId
        ? {
            id: requestedFileName,
            name: requestedFileName,
            object_path: `${fileWorkspaceId}/${encodeURIComponent(requestedFileName)}`,
          }
        : undefined))
    : undefined;
  const preview = previewId ? files.find((file) => file.id === previewId) : requestedMatch;

  return (
    <section className="artifact-documents" role="tabpanel" aria-label="เอกสาร">
      {preview ? (
        <FilePreviewPane
          key={preview.id}
          name={preview.name}
          path={preview.object_path}
          host={host}
          {...(onAskFix ? { onAskFix } : {})}
          back
          onClose={() => {
            setPreviewId(null);
            onClearRequestedFile?.();
          }}
          fail={fail}
        />
      ) : files.length ? (
        <ul className="artifact-file-list">
          {files.map((file) => (
            <li key={file.id} className="row-hit-host">
              <div>
                <strong>
                  {file.mime.startsWith('image/') || isImageFileName(file.name) ? (
                    <ImageIcon size={14} aria-hidden="true" />
                  ) : (
                    <FileText size={14} aria-hidden="true" />
                  )}{' '}
                  {file.name}
                </strong>
                <small>{bytes(file.bytes)}</small>
              </div>
              <div className="artifact-file-actions">
                <button
                  className="icon-button row-hit"
                  type="button"
                  aria-label={'ดูไฟล์ ' + file.name}
                  title="ดูไฟล์"
                  onClick={() => setPreviewId(file.id)}
                >
                  <Eye size={17} />
                </button>
                <button
                  className="icon-button"
                  type="button"
                  aria-label={'ดาวน์โหลด ' + file.name}
                  title="ดาวน์โหลด"
                  onClick={() =>
                    void host
                      .download(file.object_path)
                      .then((blob) => saveBlob(blob, file.name))
                      .catch(fail)
                  }
                >
                  <Download size={17} />
                </button>
                <button
                  className="icon-button"
                  type="button"
                  aria-label={'ลบ ' + file.name}
                  title="ลบไฟล์"
                  onClick={() => setDeleting(file)}
                >
                  <Trash2 size={17} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">ยังไม่มีเอกสารใน Workspace นี้</p>
      )}
      {deleting && (
        <DeleteDocumentDialog
          file={deleting}
          cloud
          host={host}
          tenant={tenant}
          refresh={refresh}
          fail={fail}
          onClose={() => setDeleting(null)}
        />
      )}
    </section>
  );
}
