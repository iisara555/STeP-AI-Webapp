import { useState } from 'react';
import { Modal, Swap } from './components.tsx';
import { GoogleSignIn } from './GoogleSignIn.tsx';
import { ApiError, type Host } from './host.ts';

/** Where "แจ้งปัญหา / เสนอแนะ" was opened: from an answer (which can be attached) or from the menu. */
export type ReportAsk = { answerOf?: string; index?: number; text?: string };

// Desktop's words for the intake's answers (desktop/src/messages.ts), with the sign-in one for the web.
const ERRORS: Record<string, string> = {
  FEEDBACK_SUBMIT_UNAVAILABLE: 'ผู้ดูแลปิดช่องทางแจ้งปัญหาและข้อเสนอแนะไว้',
  FEEDBACK_SUBMIT_TOO_LARGE: 'ข้อความยาวเกินไป กรุณาย่อให้สั้นลงแล้วส่งอีกครั้ง',
  FEEDBACK_SUBMIT_FAILED: 'ส่งไม่สำเร็จ กรุณาตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง',
  FEEDBACK_SUBMIT_REJECTED:
    'ช่องทางรับความเห็นยังไม่พร้อมรับเรื่องนี้ กรุณาลองใหม่ภายหลังหรือแจ้งผู้ดูแลโดยตรง',
  FEEDBACK_SUBMIT_SIGN_IN:
    'การส่งเรื่องต้องยืนยันบัญชี Google ขององค์กรล่าสุด กรุณายืนยันด้านล่างแล้วกดส่งอีกครั้ง',
  FEEDBACK_SUBMIT_LIMIT: 'วันนี้ส่งครบจำนวนที่รับต่อวันแล้ว กรุณาส่งอีกครั้งพรุ่งนี้',
  FEEDBACK_PRIVACY: 'พบข้อมูลส่วนบุคคลหรือรหัสลับในข้อความ จึงยังส่งไม่ได้ กรุณาลบส่วนนั้นแล้วส่งอีกครั้ง',
  FEEDBACK_INVALID: 'กรุณาพิมพ์ว่าเกิดอะไรขึ้นหรืออยากให้ปรับอะไร',
};
const CATEGORIES = [
  ['problem', 'ปัญหาการใช้งาน'],
  ['idea', 'ข้อเสนอแนะ'],
  ['answer', 'คำตอบไม่ถูกต้อง'],
] as const;
const REPORT_EXAMPLES: Record<(typeof CATEGORIES)[number][0], string> = {
  problem: 'เช่น กดส่งออก Word ในหน้าร่าง TOR แล้วไฟล์ไม่ดาวน์โหลด (ห้ามใส่ข้อมูลส่วนบุคคล)',
  idea: 'เช่น อยากให้เลือกแม่แบบที่ใช้บ่อยในหน้าร่างเอกสารได้',
  answer: 'เช่น คำตอบอ้างระเบียบฉบับเก่า หรือสรุปตัวเลขไม่ตรงเอกสารแนบ (ห้ามใส่ข้อมูลส่วนบุคคล)',
};

/**
 * Desktop's "แจ้งปัญหา / เสนอแนะ" (desktop/src/feedback.tsx ReportDialog): a problem, an idea or a wrong answer, to the
 * app's administrators through the same intake. Before anything is sent the dialog says exactly what goes and where,
 * as Desktop's confirmation does.
 */
export function ReportDialog({
  host,
  tenant,
  ask,
  intake,
  userName,
  team,
  googleClientId,
  gatewayBaseUrl,
  onClose,
}: {
  host: Host;
  tenant: string;
  ask: ReportAsk;
  /** The intake's host, named in the confirmation. */
  intake: string;
  userName: string;
  team: string;
  googleClientId?: string;
  gatewayBaseUrl?: string;
  onClose: () => void;
}) {
  const fromAnswer = Boolean(ask.answerOf) && ask.index !== undefined;
  const [category, setCategory] = useState<(typeof CATEGORIES)[number][0]>(fromAnswer ? 'answer' : 'problem'),
    [text, setText] = useState(ask.text || ''),
    [includeName, setIncludeName] = useState(Boolean(userName)),
    [attachAnswer, setAttachAnswer] = useState(false),
    [confirming, setConfirming] = useState(false),
    [sending, setSending] = useState(false),
    [error, setError] = useState(''),
    [reference, setReference] = useState(''),
    [localDelivery, setLocalDelivery] = useState(false);
  const who = userName + (team ? ' ทีม ' + team.toUpperCase() : '');
  const send = async () => {
    setSending(true);
    setError('');
    try {
      const sent = await host.call<{ reference: string; delivery?: 'local' }>('feedback.send', {
        tenant,
        category,
        text,
        includeName,
        ...(fromAnswer && attachAnswer ? { answerOf: ask.answerOf, index: ask.index } : {}),
      });
      setLocalDelivery(sent.delivery === 'local');
      setReference(sent.reference);
    } catch (e) {
      const code = (e as { code?: string })?.code || '';
      setError(ERRORS[code] || ERRORS.FEEDBACK_SUBMIT_FAILED);
      setConfirming(false);
    } finally {
      setSending(false);
    }
  };
  if (reference)
    return (
      <Modal title="แจ้งปัญหา / เสนอแนะ" onClose={onClose}>
        <p role="status">ส่งถึงผู้ดูแลแล้ว เลขที่ {reference} ขอบคุณที่ช่วยให้แอปดีขึ้นครับ</p>
        {localDelivery && <p>บันทึกเรื่องไว้ในหน้าผู้ดูแลระบบของเว็บแล้ว โดยไม่ได้ส่งไป Google Sheet</p>}
        <footer>
          <button className="primary" onClick={onClose}>
            ปิด
          </button>
        </footer>
      </Modal>
    );
  if (confirming)
    return (
      <Modal title="ส่งเรื่องนี้ถึงผู้ดูแลแอป" onClose={() => setConfirming(false)}>
        <p>
          ระบบจะส่งข้อความของคุณ{fromAnswer && attachAnswer ? ' คำตอบของ AI ที่แนบ' : ''}
          {includeName && userName ? ` ชื่อผู้ส่ง (${who})` : ''} ไปยังช่องทางรับความเห็นของผู้ดูแล ({intake}{' '}
          และหน้าผู้ดูแลระบบของเว็บนี้) ไม่มีการส่งบทสนทนา ไฟล์ หรือร่างเอกสารอื่น
        </p>
        <p className="small muted">
          หากช่องทาง Google Sheet ขอให้เข้าสู่ระบบซ้ำ ระบบจะรับเรื่องไว้ในหน้าผู้ดูแลระบบของเว็บแทน
        </p>
        <p className="small muted">
          {includeName && userName
            ? 'บัญชี Google ขององค์กรที่เข้าสู่ระบบอยู่ใช้ยืนยันว่าคุณเป็นพนักงาน และบันทึกไว้คู่กับชื่อ'
            : 'บัญชี Google ขององค์กรที่เข้าสู่ระบบอยู่ใช้ยืนยันว่าคุณเป็นพนักงานเท่านั้น ไม่บันทึกไว้กับเรื่องนี้'}
        </p>
        <footer>
          <button onClick={() => setConfirming(false)} disabled={sending}>
            ยกเลิก
          </button>
          <button className="primary" onClick={() => void send()} disabled={sending}>
            <Swap busy={sending} label="ส่งถึงผู้ดูแล" busyLabel="กำลังส่ง" />
          </button>
        </footer>
      </Modal>
    );
  return (
    <Modal title="แจ้งปัญหา / เสนอแนะ" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return setError(ERRORS.FEEDBACK_INVALID);
          setConfirming(true);
        }}
      >
        <div className="feedback-scope" role="radiogroup" aria-label="เรื่องที่จะแจ้ง">
          {CATEGORIES.map(([id, label]) => (
            <label key={id}>
              <input
                type="radio"
                name="category"
                checked={category === id}
                onChange={() => setCategory(id)}
              />
              {label}
            </label>
          ))}
        </div>
        <label className="feedback-field">
          เล่าสั้น ๆ ว่าเกิดอะไรขึ้น หรืออยากให้ปรับอะไร
          <textarea
            autoFocus
            value={text}
            rows={5}
            maxLength={2000}
            placeholder={REPORT_EXAMPLES[category]}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        {fromAnswer && (
          <label className="feedback-check">
            <input
              type="checkbox"
              checked={attachAnswer}
              onChange={(e) => setAttachAnswer(e.target.checked)}
            />
            แนบคำตอบของ AI ข้อนี้ไปด้วย
          </label>
        )}
        {userName && (
          <label className="feedback-check">
            <input type="checkbox" checked={includeName} onChange={(e) => setIncludeName(e.target.checked)} />
            ใส่ชื่อของฉัน ({who}) เพื่อให้ผู้ดูแลติดต่อกลับได้
          </label>
        )}
        {error && (
          <p className="report-error" role="alert">
            {error}
          </p>
        )}
        {error === ERRORS.FEEDBACK_SUBMIT_SIGN_IN && googleClientId && gatewayBaseUrl && (
          <GoogleSignIn
            clientId={googleClientId}
            baseUrl={gatewayBaseUrl}
            autoSelect={false}
            onSignedIn={() => setError('')}
            onError={(e) =>
              setError(
                e instanceof ApiError && ERRORS[e.code] ? ERRORS[e.code] : ERRORS.FEEDBACK_SUBMIT_FAILED,
              )
            }
          />
        )}
        <p className="small muted">
          ส่งเฉพาะข้อความนี้ ไม่ส่งบทสนทนา ไฟล์ หรือร่างอื่น ข้อความที่มีข้อมูลส่วนบุคคลจะส่งไม่ได้
        </p>
        <footer>
          <button type="button" onClick={onClose}>
            ยกเลิก
          </button>
          <button className="primary" disabled={!text.trim()}>
            ส่งถึงผู้ดูแล
          </button>
        </footer>
      </form>
    </Modal>
  );
}
