import { useEffect, useState } from 'react';
import type { Run } from '../../packages/harness-core/src/contracts.ts';
import type { ViewProps } from './App.tsx';
import { ChatAnswer } from './ChatAnswer.tsx';
import { streamBatchMs } from './chat-shared.ts';
import type { Host } from './host.ts';
import { visibleStream } from './visible-stream.ts';

/** Batch incoming tokens so rendering Markdown never blocks each individual stream event. */
export function StreamingAnswer({
  host,
  workspaceId,
  documents,
  onPreviewFile,
  run,
  saved,
}: {
  host: Host;
  workspaceId?: string;
  documents?: ViewProps['data']['documents'];
  onPreviewFile?: (fileName: string) => void;
  run: Run;
  /** This run's answer, when the transcript already holds it while the run still reads as running. */
  saved?: string;
}) {
  const [streamed, setStreamed] = useState<string>();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let latest = '';
    const detach = host.watchRunText?.(run.id, (text) => {
      latest = text;
      timer ??= setTimeout(() => {
        timer = undefined;
        setStreamed(latest);
      }, streamBatchMs(text.length));
    });
    return () => {
      detach?.();
      clearTimeout(timer);
    };
  }, [host, run.id]);
  const raw = streamed ?? run.partial;
  const text = visibleStream(raw);
  // A fast answer can be saved before the run's status catches up: the transcript shows it, so it is not shown twice.
  const shown = saved !== undefined && text.trim() !== '' && saved.includes(text.trim());
  return text && !shown && !raw.includes('<document_draft>') ? (
    <ChatAnswer
      text={text}
      fromAI
      host={host}
      workspaceId={workspaceId}
      documents={documents}
      onPreviewFile={onPreviewFile}
    />
  ) : null;
}
