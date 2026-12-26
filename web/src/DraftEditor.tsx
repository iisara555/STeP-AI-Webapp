import { EditorContent, useEditorState, type Editor } from '@tiptap/react';
import { closeHistory } from '@tiptap/pm/history';
import { useEffect, useRef, useState } from 'react';
import { Redo2, Table, Undo2 } from 'lucide-react';
import { createDraftEditor } from '../../harness/desktop/src/draft-editor.ts';
import {
  documentMarkdown,
  markdownDocument,
  plainDocument,
  type DraftNode,
} from '../../harness/desktop/src/draft.ts';
import { DocumentToolbar } from '../../harness/desktop/src/document-toolbar.tsx';
import { Busy, Skeleton } from './components.tsx';
import { prepareDraftImage, type DraftImageLoader } from './draft-images.ts';

type DraftValue = { text: string; document?: DraftNode };
type ImageAttrs = { assetId: string; widthCm: number; alt: string };

// A toolbar action gets its own undo step even if it follows an adjacent edit immediately.
const draftChange = (editor: Editor) =>
  editor
    .chain()
    .focus()
    .command(({ tr }) => {
      closeHistory(tr);
      return true;
    });

function loadDraftContent(editor: Editor, value: DraftValue) {
  const parsed = value.document ?? markdownDocument(value.text);
  const content = parsed.content?.length ? parsed : plainDocument('');
  // A save can return a new object for the same document. Keep selection and undo history.
  if (!editor.state.doc.eq(editor.schema.nodeFromJSON(content)))
    editor.chain().setMeta('addToHistory', false).setContent(content, { emitUpdate: false }).run();
}

function TableAndHistory({ editor }: { editor: Editor }) {
  const state = useEditorState({
    editor,
    selector: ({ editor }) => ({
      table: editor.isActive('table'),
      insert: editor.can().insertTable({ rows: 3, cols: 2, withHeaderRow: true }),
      undo: editor.can().undo(),
      redo: editor.can().redo(),
    }),
  });
  return (
    <div className="draft-extra-tools" role="group" aria-label="ตารางและการแก้ไข">
      <button
        type="button"
        className="quiet"
        disabled={!state.undo}
        title="เลิกทำ"
        aria-label="เลิกทำ"
        onClick={() => editor.chain().focus().undo().run()}
      >
        <Undo2 size={16} />
      </button>
      <button
        type="button"
        className="quiet"
        disabled={!state.redo}
        title="ทำซ้ำ"
        aria-label="ทำซ้ำ"
        onClick={() => editor.chain().focus().redo().run()}
      >
        <Redo2 size={16} />
      </button>
      {state.table ? (
        <select
          aria-label="จัดการตาราง"
          value=""
          onChange={(event) => {
            const chain = draftChange(editor);
            switch (event.target.value) {
              case 'row':
                chain.addRowAfter().run();
                break;
              case 'column':
                chain.addColumnAfter().run();
                break;
              case 'header':
                chain.toggleHeaderRow().run();
                break;
              case 'remove-row':
                chain.deleteRow().run();
                break;
              case 'remove-column':
                chain.deleteColumn().run();
                break;
              case 'remove-table':
                chain.deleteTable().run();
                break;
            }
          }}
        >
          <option value="" disabled>
            จัดการตาราง
          </option>
          <option value="row">เพิ่มแถวด้านล่าง</option>
          <option value="column">เพิ่มคอลัมน์ด้านขวา</option>
          <option value="header">สลับแถวหัวตาราง</option>
          <option value="remove-row">ลบแถว</option>
          <option value="remove-column">ลบคอลัมน์</option>
          <option value="remove-table">ลบตาราง</option>
        </select>
      ) : (
        <button
          type="button"
          className="quiet"
          disabled={!state.insert}
          onClick={() => draftChange(editor).insertTable({ rows: 3, cols: 2, withHeaderRow: true }).run()}
        >
          <Table size={16} />
          แทรกตาราง
        </button>
      )}
    </div>
  );
}

export function DraftEditor({
  value,
  onChange,
  onError,
  onUnavailable,
  loadImage,
  addImage,
}: {
  value: DraftValue;
  onChange: (value: DraftValue) => void;
  onError: (error: unknown) => void;
  onUnavailable: () => void;
  loadImage: DraftImageLoader;
  addImage: (image: Awaited<ReturnType<typeof prepareDraftImage>>) => Promise<ImageAttrs>;
}) {
  const [editor, setEditor] = useState<Editor>();
  const [adding, setAdding] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const latest = useRef({ value, onChange, onError, onUnavailable, loadImage });
  latest.current = { value, onChange, onError, onUnavailable, loadImage };
  const editorValue = useRef<{ editor: Editor; value: DraftValue }>(undefined);

  useEffect(() => {
    let active = true;
    let instance: Editor | undefined;
    void createDraftEditor({
      ariaLabel: 'ร่างเอกสาร',
      loadImage: async (id) => ({
        dataUrl: 'data:image/png;base64,' + (await latest.current.loadImage(id)).data,
      }),
      onUpdate: () => {
        if (!active || !instance) return;
        const document: DraftNode = instance.getJSON() as DraftNode;
        const next = { text: documentMarkdown(document), document };
        editorValue.current = { editor: instance, value: next };
        latest.current.onChange(next);
      },
    })
      .then((created) => {
        if (!active) return created.destroy();
        instance = created;
        // Suspense can recreate the editor while retaining React state for this pane.
        // Seed every new instance before putting it on screen.
        const initial = latest.current.value;
        loadDraftContent(created, initial);
        editorValue.current = { editor: created, value: initial };
        setEditor(created);
      })
      .catch((error) => {
        if (!active) return;
        latest.current.onUnavailable();
        latest.current.onError(error);
      });
    return () => {
      active = false;
      instance?.destroy();
    };
  }, []);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const previous = editorValue.current;
    if (
      previous?.editor === editor &&
      value.text === previous.value.text &&
      value.document === previous.value.document
    )
      return;
    try {
      loadDraftContent(editor, value);
      editorValue.current = { editor, value };
    } catch (error) {
      latest.current.onUnavailable();
      latest.current.onError(error);
    }
  }, [editor, value]);

  const insertImage = async (file: File) => {
    if (!editor || adding) return;
    setAdding(true);
    try {
      const image = await prepareDraftImage(file);
      if (editor.isDestroyed) return;
      const attrs = await addImage(image);
      if (!editor.isDestroyed)
        draftChange(editor)
          .insertContent([{ type: 'image', attrs }, { type: 'caption' }])
          .run();
    } catch (error) {
      if (!editor.isDestroyed) onError(error);
    } finally {
      if (!editor.isDestroyed) setAdding(false);
    }
  };
  if (!editor || editor.isDestroyed) return <Skeleton label="กำลังเปิดตัวแก้ไขร่าง" lines={6} />;
  return (
    <>
      <div className="draft-tools">
        <DocumentToolbar
          editor={editor}
          locked={false}
          disabled={false}
          onImage={() => picker.current?.click()}
        />
        <TableAndHistory editor={editor} />
        <input
          ref={picker}
          type="file"
          accept="image/png,image/jpeg"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void insertImage(file);
          }}
        />
        {adding && <Busy label="กำลังแทรกรูปภาพ" />}
      </div>
      <div className="editor-scroll">
        <EditorContent editor={editor} />
      </div>
    </>
  );
}
