import { Fragment, useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { X, AlertCircle, Copy, LoaderCircle } from './icons.tsx';
import { errorView } from '../../packages/harness-core/src/index.ts';
import { ApiError } from './host.ts';
import type { Memory } from '../../packages/harness-core/src/contracts.ts';
import { isProfilePhoto } from '../../packages/harness-core/src/profile-photo.ts';
import chatArt from './assets/illustrations/chat.webp';
import connectionsArt from './assets/illustrations/connections.webp';
import ideaArt from './assets/illustrations/idea.webp';
import mediaArt from './assets/illustrations/media-couple.webp';
import receiptArt from './assets/illustrations/receipt.webp';
import skillsArt from './assets/illustrations/skills.webp';
import teamworkArt from './assets/illustrations/teamwork.webp';
import workspaceArt from './assets/illustrations/workspace.webp';

// The Desktop app's hand-drawn scenes (see DESIGN.md for their source). Decorative: headings carry the meaning.
const illustrations = {
  chat: chatArt,
  connections: connectionsArt,
  idea: ideaArt,
  media: mediaArt,
  receipt: receiptArt,
  skills: skillsArt,
  teamwork: teamworkArt,
  workspace: workspaceArt,
};
/** Each picture's own size, so the page keeps its space before it arrives and nothing below it jumps (CLS). */
const artSize: Record<keyof typeof illustrations, [number, number]> = {
  chat: [440, 390],
  connections: [440, 390],
  idea: [640, 640],
  media: [301, 480],
  receipt: [440, 390],
  skills: [440, 390],
  teamwork: [640, 640],
  workspace: [440, 390],
};
export function Art({ scene, className = '' }: { scene: keyof typeof illustrations; className?: string }) {
  return (
    <img
      className={'illustration ' + className}
      src={illustrations[scene]}
      width={artSize[scene][0]}
      height={artSize[scene][1]}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  );
}
/** The original symbol artwork: colour on light surfaces, white mono on dark. Never redrawn or recoloured. */
export function BrandSymbol() {
  return (
    <span className="brand-symbol" role="img" aria-label="STeP">
      <img className="on-light" src="/step-symbol-colour.svg" alt="" />
      <img className="on-dark" src="/step-symbol-mono-white.svg" alt="" />
    </span>
  );
}
/** A small set of mutually exclusive filters, announced as tabs. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  className = 'segmented',
}: {
  label: string;
  value: T;
  options: { value: T; label: ReactNode; disabled?: boolean }[];
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div className={className} role="tablist" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={value === o.value}
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
export function Modal({
  title,
  children,
  onClose,
  className,
  open = true,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  /** Extra class on the dialog, e.g. `wide` for an editor. */
  className?: string;
  /** Keep mounted without blocking the page (e.g. minimized voice note recorder). */
  open?: boolean;
}) {
  const id = useId(),
    ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);
  useEffect(() => {
    const dialog = ref.current;
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={className ? `modal ${className}` : 'modal'}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <header>
        <h2 id={id}>{title}</h2>
        <button className="icon-button" aria-label="ปิด" onClick={onClose}>
          <X size={20} />
        </button>
      </header>
      {children}
    </dialog>
  );
}
export type ConfirmAsk = { question: string; action: string; danger?: boolean };
/** Asks inside the open sheet, at its foot, instead of stacking a browser dialog on top of it. `bar` is placed in
    the sheet; `ask` resolves true when the person picks the action. */
export function useInlineConfirm() {
  const [pending, setPending] = useState<(ConfirmAsk & { resolve: (ok: boolean) => void }) | null>(null);
  const ask = useCallback(
    (question: ConfirmAsk) =>
      new Promise<boolean>((resolve) =>
        setPending((current) => {
          current?.resolve(false);
          return { ...question, resolve };
        }),
      ),
    [],
  );
  const settle = (ok: boolean) => {
    pending?.resolve(ok);
    setPending(null);
  };
  const bar = pending ? (
    <div className="inline-confirm" role="alertdialog" aria-label={pending.question}>
      <p>{pending.question}</p>
      <div className="inline-actions">
        <button type="button" onClick={() => settle(false)}>
          ยกเลิก
        </button>
        <button
          type="button"
          className={pending.danger ? 'danger' : 'primary'}
          autoFocus
          onClick={() => settle(true)}
        >
          {pending.action}
        </button>
      </div>
    </div>
  ) : null;
  return { ask, bar };
}
export function ErrorNotice({
  error,
  onDismiss,
  onAction,
}: {
  error: unknown;
  onDismiss: () => void;
  onAction?: (code: string) => void;
}) {
  const code =
    error instanceof ApiError
      ? error.code
      : error instanceof Error && /^[A-Z_]+$/.test(error.message)
        ? error.message
        : 'NETWORK_ERROR';
  const view = errorView(code);
  return (
    <div className="error-notice" role="alert">
      <AlertCircle size={22} />
      <div>
        <strong>{view.title}</strong>
        <p>{view.detail}</p>
        <div className="inline-actions">
          {onAction &&
            /^(UNAUTHENTICATED|ACCESS_DENIED|AI_|HARNESS_|SERVER_NOT_CONFIGURED|SERVER_ERROR|GOOGLE_|STORAGE_|DOCUMENT_|FILE_INVALID|UPLOAD_PENDING|NETWORK_ERROR|MEMBER_LIMIT|MEMORY_LIMIT)/.test(
              code,
            ) && <button onClick={() => onAction(code)}>{view.action}</button>}
          <button
            onClick={() =>
              navigator.clipboard
                .writeText(
                  `STeP AI Webapp ${code}${error instanceof ApiError && error.requestId ? ' ' + error.requestId : ''}`,
                )
                .catch(() => {})
            }
          >
            <Copy size={14} />
            คัดลอกรหัสปัญหา
          </button>
        </div>
      </div>
      <button className="icon-button" onClick={onDismiss} aria-label="ปิดข้อความแจ้งปัญหา">
        <X size={18} />
      </button>
    </div>
  );
}
export function Empty({
  icon,
  art,
  title,
  detail,
  children,
}: {
  icon?: ReactNode;
  art?: keyof typeof illustrations;
  title: string;
  detail: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      {art ? <Art scene={art} /> : icon && <div className="empty-icon">{icon}</div>}
      <h2>{title}</h2>
      <p>{detail}</p>
      {children}
    </div>
  );
}
/** A button label that turns into a working label in the same space: the button keeps the width of the longer one,
    so nothing beside it moves while it works. */
export function Swap({ busy, label, busyLabel }: { busy: boolean; label: ReactNode; busyLabel: ReactNode }) {
  return (
    <span className="swap" data-busy={busy || undefined}>
      <span aria-hidden={busy || undefined}>{label}</span>
      <span aria-hidden={!busy || undefined}>
        <LoaderCircle size={16} className="spin" aria-hidden="true" />
        {busyLabel}
      </span>
    </span>
  );
}
/** The one loading look for content that is on its way: quiet bars where it will be, the words for screen readers.
    A spinner with words (Busy) is only for an action the person started. `fill` covers a fixed frame, e.g. a picture. */
export function Skeleton({
  label = 'กำลังโหลด',
  lines = 3,
  fill = false,
}: {
  label?: string;
  lines?: number;
  fill?: boolean;
}) {
  return (
    <div className={fill ? 'skeleton fill' : 'skeleton'} role="status">
      {Array.from({ length: fill ? 1 : lines }, (_, i) => (
        <span key={i} aria-hidden="true" />
      ))}
      <span className="sr-only">{label}</span>
    </div>
  );
}
export function Busy({ label = 'กำลังโหลด' }: { label?: string }) {
  return (
    <span className="busy" role="status">
      <LoaderCircle size={16} className="spin" />
      {label}
    </span>
  );
}
/** Facts about one item, spaced apart rather than joined with a dot. Text from the server that still joins its
    parts with " · " is split here, so older stored cards read the same. */
export function Meta({ items, className }: { items: ReactNode[] | string; className?: string }) {
  const list = (typeof items === 'string' ? splitDots(items) : items).filter(
    (item) => item !== '' && item !== 0 && item !== null && item !== undefined && item !== false,
  );
  if (!list.length) return null;
  return (
    <span className={className ? 'meta ' + className : 'meta'}>
      {list.map((item, i) => (
        // The space keeps the parts apart for screen readers and copied text; the gap spaces them on screen.
        <Fragment key={i}>
          {i > 0 && ' '}
          <span>{item}</span>
        </Fragment>
      ))}
    </span>
  );
}
/** Parts of a " · " joined line, for text that must stay a plain string (tooltips, labels). */
export const splitDots = (text: string) =>
  text
    .split(' · ')
    .map((part) => part.trim())
    .filter(Boolean);
/** Private is the normal case, so only a shared item carries a tag (badges mark exceptions). */
export function Visibility({ shared = false }: { shared?: boolean }) {
  return shared ? <span className="badge shared">แชร์ใน workspace</span> : null;
}
export const bytes = (n: number) =>
  new Intl.NumberFormat('th-TH', { maximumFractionDigits: 1 }).format(n / 1000000) + ' MB';
export const number = (n: number) => new Intl.NumberFormat('th-TH').format(n);
// Bundled with the app, so a picture never loads from another site. Only the chosen id is stored.
const avatarFiles = import.meta.glob<string>('./assets/avatars/*.webp', { eager: true, import: 'default' });
export const avatarSrc = (id: string) => avatarFiles[`./assets/avatars/${id}.webp`];
/** The employee's chosen drawing, or the first letter of their name in a circle, as on Desktop. */
export function Avatar({
  id,
  picture,
  fallback,
  className = '',
}: {
  id?: string;
  picture?: string;
  fallback: string;
  className?: string;
}) {
  const src = isProfilePhoto(picture) ? picture : id ? avatarSrc(id) : undefined;
  return (
    <span className={`avatar-badge ${src ? 'has-picture' : ''} ${className}`} aria-hidden="true">
      {src ? <img src={src} alt="" draggable={false} /> : fallback}
    </span>
  );
}
/** Desktop's memory types, in its order and wording. */
export const MEMORY_KINDS: [Memory['kind'], string][] = [
  ['preference', 'ความชอบในการทำงาน'],
  ['feedback', 'ข้อแก้ไข'],
  ['project', 'บริบทโครงการ'],
  ['reference', 'ข้อมูลอ้างอิง'],
];
/** Shown wherever the employee confirms sending data while the organization uses a free Gemini key. */
export function FreeTierNote({ ai }: { ai?: { freeTier?: boolean } }) {
  if (!ai?.freeTier) return null;
  return (
    <p className="warning-note">
      ช่วงทดลองใช้ Gemini รุ่นฟรีของ Google AI Studio: Google อาจนำข้อความ ไฟล์ และคำตอบไปปรับปรุงบริการ
      และอาจให้คนตรวจอ่าน ใช้เฉพาะข้อมูลที่ไม่เป็นความลับหรือข้อมูลสมมติ
      และอาจถูกจำกัดจำนวนครั้งต่อนาทีหรือต่อวัน
    </p>
  );
}
