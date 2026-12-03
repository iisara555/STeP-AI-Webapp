import { useRef, useState } from 'react';
import { Modal } from './components.tsx';
import { saveBlob } from './host.ts';

const subject = 'คำเชิญ STeP AI';
const heading = 'ยินดีต้อนรับสู่ STeP AI';
const welcome = 'คุณได้รับเชิญให้ใช้ Cloud Workspace สำหรับถาม AI ร่างเอกสาร และทำงานของ STeP';
const help = 'หากเข้าสู่ระบบไม่ได้ ให้ติดต่อผู้ดูแล STeP AI';
const action = 'เปิด Cloud Workspace';
const filename = 'STeP-AI-invitation.eml';

const utf8Base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

function draftFile(to: string, text: string, html: string) {
  const boundary = 'step-ai-invitation';
  const part = (type: 'plain' | 'html', body: string) => [
    '--' + boundary,
    'Content-Type: text/' + type + '; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    utf8Base64(body)
      .match(/.{1,76}/g)
      ?.join('\r\n') ?? '',
  ];
  // Encode the Thai subject and include a text version for clients that display plain mail.
  const message = [
    'To: ' + to,
    'Subject: =?UTF-8?B?' + utf8Base64(subject) + '?=',
    'X-Unsent: 1',
    'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="' + boundary + '"',
    '',
    ...part('plain', text),
    ...part('html', '<!doctype html><html lang="th"><meta charset="UTF-8"><body>' + html + '</body></html>'),
    '--' + boundary + '--',
    '',
  ].join('\r\n');
  return new Blob([message], { type: 'message/rfc822' });
}

export const isInviteEmail = (email: string) =>
  email.length <= 254 && /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email);

export function InviteEmail({ email, onClose }: { email: string; onClose: () => void }) {
  const card = useRef<HTMLTableElement>(null);
  const [status, setStatus] = useState('');
  const url = new URL('/', location.origin).href;
  const signIn = 'ลงชื่อเข้าใช้ด้วยบัญชี Google ' + email;
  const text = [heading, welcome, action + ' ' + url, signIn, help, 'ทีม STeP AI'].join('\r\n\r\n');
  const mailto =
    'mailto:' +
    encodeURIComponent(email).replace('%40', '@') +
    '?subject=' +
    encodeURIComponent(subject) +
    '&body=' +
    encodeURIComponent(text);

  const copy = async () => {
    if (!card.current) return;
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([card.current.outerHTML], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        }),
      ]);
      setStatus('คัดลอกแล้ว วางในเนื้อหาอีเมลเพื่อส่งได้เลย');
    } catch {
      setStatus('คัดลอกแบบจัดรูปแบบไม่ได้ กรุณาดาวน์โหลดไฟล์ .eml หรือเปิดแอปอีเมล');
    }
  };

  return (
    <Modal title="อีเมลเชิญเข้าใช้งาน" onClose={onClose}>
      <div className="invite-email-meta">
        <p>
          <strong>ถึง</strong> {email}
        </p>
        <p>
          <strong>หัวเรื่อง</strong> {subject}
        </p>
      </div>
      {/* The preview is the content exported to email. Inline styles survive copying into mail clients. */}
      <table
        ref={card}
        role="presentation"
        width="100%"
        cellSpacing={0}
        cellPadding={0}
        style={{
          tableLayout: 'fixed',
          backgroundColor: '#fffcf5',
          border: '1px solid #e6dab8',
          borderRadius: '12px',
          color: '#292319',
          fontFamily: 'Tahoma, Arial, sans-serif',
          fontSize: '14px',
          lineHeight: 1.7,
        }}
      >
        <tbody>
          <tr>
            <td style={{ padding: '17px 22px', borderBottom: '1px solid #e6dab8' }}>
              <strong
                style={{
                  backgroundColor: '#ffce42',
                  borderRadius: '5px',
                  padding: '4px 9px',
                  color: '#221a09',
                }}
              >
                STeP AI
              </strong>
              <span style={{ marginLeft: '9px', color: '#64573e' }}>Cloud Workspace</span>
            </td>
          </tr>
          <tr>
            <td style={{ padding: '18px 22px 22px', overflowWrap: 'anywhere' }}>
              <h3 style={{ fontSize: '22px', margin: '0 0 7px', color: '#292319' }}>{heading}</h3>
              <p style={{ margin: '0 0 16px' }}>{welcome}</p>
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  display: 'inline-block',
                  backgroundColor: '#ffce42',
                  color: '#221a09',
                  borderRadius: '6px',
                  padding: '8px 14px',
                  fontWeight: 700,
                  textDecoration: 'none',
                }}
              >
                {action}
              </a>
              <p style={{ margin: '16px 0 4px' }}>{signIn}</p>
              <p style={{ margin: '0 0 10px', color: '#64573e' }}>{help}</p>
              <p style={{ margin: 0, color: '#64573e' }}>ทีม STeP AI</p>
            </td>
          </tr>
        </tbody>
      </table>
      {status && (
        <p className="invite-email-status small" role="status">
          {status}
        </p>
      )}
      <footer>
        <a className="invite-compose" href={mailto}>
          เปิดแอปอีเมล
        </a>
        <button
          type="button"
          onClick={() => {
            if (card.current) saveBlob(draftFile(email, text, card.current.outerHTML), filename);
          }}
        >
          ดาวน์โหลด .eml
        </button>
        <button type="button" className="primary" onClick={() => void copy()}>
          คัดลอกแบบจัดรูปแบบ
        </button>
      </footer>
    </Modal>
  );
}
