import { useEffect, useRef, useState } from 'react';
import { Check } from './icons.tsx';
import type { MemberProfile } from '../../packages/harness-core/src/contracts.ts';
import {
  AVATAR_IDS,
  DEFAULT_ASSISTANT,
  DEFAULT_PROFILE,
  INTERACTION_STYLES,
  LANGUAGE_STYLES,
  PERSONALITIES,
  RETIRED_AVATAR_IDS,
  normalizeProfile,
  type InteractionStyleId,
  type Personality,
} from '../../packages/harness-core/src/assistant-profile.ts';
import { TEAMS } from '../../packages/harness-core/vendor/desktop/teams.ts';
import { isProfilePhoto } from '../../packages/harness-core/src/profile-photo.ts';
import { Avatar, Busy } from './components.tsx';
import { cloudMode } from './gateway.ts';
import type { ViewProps } from './App.tsx';

type Draft = ReturnType<typeof normalizeProfile>;
const initial = (name: string) => name.trim().slice(0, 1).toUpperCase();
const cloud = cloudMode();

async function profilePhoto(file: File) {
  if (file.size > 12 * 1024 * 1024 || !/\.(png|jpe?g|webp)$/i.test(file.name))
    throw new Error('FILE_INVALID');
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const side = Math.min(image.width, image.height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 192;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('FILE_INVALID');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 192, 192);
    ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 192, 192);
    const jpeg = canvas.toDataURL('image/jpeg', 0.8);
    if (!isProfilePhoto(jpeg)) throw new Error('FILE_INVALID');
    return jpeg;
  } finally {
    image.close();
  }
}
// Prepared examples from Desktop Settings: one request, worded in each style. No AI is called.
const example = (d: Draft) =>
  d.interaction_style === 'witty'
    ? 'ก่อนส่ง ตรวจให้ครบสามจุด: เนื้อหา ผู้รับ และไฟล์แนบ แล้วค่อยกดส่ง'
    : d.interaction_style === 'ob-oon'
      ? 'ถ้าผู้รับเปิดอ่านตอนนี้ เขาจะมีข้อมูลครบไหม? ลองตรวจเนื้อหา ผู้รับ และไฟล์แนบอีกครั้งก่อนส่ง'
      : d.personality === 'professional'
        ? 'กรุณาตรวจสอบความถูกต้องของเนื้อหา รายชื่อผู้รับ และไฟล์แนบให้ครบถ้วนก่อนส่งเอกสาร'
        : d.personality === 'concise'
          ? 'ตรวจเนื้อหา ผู้รับ และไฟล์แนบก่อนส่ง'
          : d.personality === 'custom'
            ? 'ตัวอย่างสไตล์กำหนดเองขึ้นอยู่กับคำอธิบายที่คุณใส่'
            : 'ก่อนส่ง ลองเช็กเนื้อหา ผู้รับ และไฟล์แนบอีกครั้งให้ครบครับ';

/** Profile, assistant and speaking style, as in Desktop Settings › ทั่วไป. */
export function ProfileSettings({
  host,
  data,
  tenant,
  refresh,
  fail,
  onSaved,
}: ViewProps & { onSaved: () => void }) {
  const stored = data.profiles?.find((p) => p.tenant_id === tenant);
  const storedKey = JSON.stringify({
    ...normalizeProfile(stored || DEFAULT_PROFILE),
    pic: stored?.avatar_image ?? '',
  });
  const [draft, setDraft] = useState<Draft>(normalizeProfile(stored || DEFAULT_PROFILE));
  const [picture, setPicture] = useState(stored?.avatar_image ?? '');
  const dirtyRef = useRef(false);
  const lastStoredKeyRef = useRef(storedKey);
  useEffect(() => {
    if (lastStoredKeyRef.current === storedKey) return;
    lastStoredKeyRef.current = storedKey;
    if (!dirtyRef.current) {
      setDraft(normalizeProfile(stored || DEFAULT_PROFILE));
      setPicture(stored?.avatar_image ?? '');
    }
  }, [storedKey, stored]);
  const [reading, setReading] = useState(false);
  const [photoError, setPhotoError] = useState(false);
  const [picker, setPicker] = useState(false),
    [busy, setBusy] = useState(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    dirtyRef.current = true;
    setDraft((d) => ({ ...d, [key]: value }));
  };
  const fallback = initial(draft.display_name || data.user.name || data.user.email || 'S');
  const changed =
    picture !== (stored?.avatar_image ?? '') ||
    JSON.stringify(draft) !== JSON.stringify(normalizeProfile(stored || DEFAULT_PROFILE));
  const pickPhoto = async (file: File) => {
    setReading(true);
    setPhotoError(false);
    try {
      dirtyRef.current = true;
      setPicture(await profilePhoto(file));
      set('avatar', '');
    } catch {
      setPhotoError(true);
    } finally {
      setReading(false);
    }
  };
  const pickDrawing = (id: string) => {
    dirtyRef.current = true;
    setPicture('');
    setPhotoError(false);
    set('avatar', id);
  };
  const save = async () => {
    setBusy(true);
    try {
      await host.call<MemberProfile>('profile.save', {
        tenant,
        ...draft,
        ...(cloud ? { avatar_image: picture } : {}),
      });
      dirtyRef.current = false;
      await refresh();
      onSaved();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const styleCards: [string, string, string][] = [
    ...(['coworker', 'professional', 'concise', 'custom'] as Personality[]).map(
      (id): [string, string, string] => [id, PERSONALITIES[id].label, PERSONALITIES[id].summary],
    ),
    ...Object.values(INTERACTION_STYLES).map((s): [string, string, string] => [
      s.id,
      `${s.thaiName} (${s.displayName})`,
      s.summary,
    ]),
  ];
  return (
    <>
      <h2>โปรไฟล์และทีม</h2>
      <div className="settings-card">
        <div className="profile-summary">
          <Avatar id={draft.avatar} picture={picture} fallback={fallback} className="large" />
          <button type="button" aria-expanded={picker} onClick={() => setPicker(!picker)}>
            เปลี่ยนรูป
          </button>
        </div>
        {picker && (
          <div className="avatar-section">
            {cloud && (
              <label className="profile-photo-upload">
                อัปโหลดรูปโปรไฟล์ (JPG, PNG หรือ WebP)
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                  disabled={busy || reading}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (file) void pickPhoto(file);
                  }}
                />
                {photoError && (
                  <small role="alert">เปิดรูปไม่ได้ เลือก JPG, PNG หรือ WebP ขนาดไม่เกิน 12 MB</small>
                )}
              </label>
            )}
            <div className="avatar-picker" role="radiogroup" aria-label="รูปโปรไฟล์">
              <button
                type="button"
                role="radio"
                aria-checked={!draft.avatar && !picture}
                aria-label="ใช้ตัวอักษรแรกของชื่อ"
                title="ใช้ตัวอักษรแรกของชื่อ"
                className="avatar-option"
                disabled={reading || busy}
                onClick={() => pickDrawing('')}
              >
                <Avatar fallback={fallback} />
              </button>
              {AVATAR_IDS.filter((id) => !RETIRED_AVATAR_IDS.includes(id) || id === draft.avatar).map(
                (id, i) => (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={draft.avatar === id && !picture}
                    aria-label={`ภาพที่ ${i + 1}`}
                    title={`ภาพที่ ${i + 1}`}
                    className="avatar-option"
                    disabled={reading || busy}
                    onClick={() => pickDrawing(id)}
                  >
                    <Avatar id={id} fallback="" />
                  </button>
                ),
              )}
            </div>
          </div>
        )}
        <div className="form-grid">
          <label>
            ชื่อเรียกของคุณ
            <input
              value={draft.display_name}
              maxLength={60}
              placeholder={data.user.name || 'เช่น ต้น'}
              onChange={(e) => set('display_name', e.target.value)}
            />
          </label>
          <label>
            ทีมหลัก
            <select value={draft.team} onChange={(e) => set('team', e.target.value)}>
              <option value="">ยังไม่แน่ใจ เลือกภายหลัง</option>
              {TEAMS.map((team) => (
                <option key={team.id} value={team.id}>
                  {team.id.toUpperCase()} {team.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="small muted">
          ทีมใช้เลือกงานตัวอย่างและเป็นบริบทให้ผู้ช่วย ไม่ได้เปลี่ยนสิทธิ์เข้าถึงข้อมูล
          {cloud && ' ผู้ดูแลเห็นทีมนี้ในหน้าการใช้จ่าย'}
        </p>
      </div>
      <h2>ผู้ช่วยของคุณ</h2>
      <div className="settings-card">
        <div className="form-grid">
          <label>
            ชื่อผู้ช่วย
            <input
              value={draft.assistant_name}
              maxLength={60}
              placeholder={DEFAULT_ASSISTANT}
              onChange={(e) => set('assistant_name', e.target.value)}
            />
          </label>
          <label>
            ภาษาในแชต
            <select
              value={draft.chat_language}
              onChange={(e) => set('chat_language', e.target.value as Draft['chat_language'])}
            >
              <option value="auto">ตามภาษาที่พิมพ์</option>
              <option value="th">ไทย</option>
              <option value="en">English</option>
            </select>
          </label>
        </div>
        <h3>สไตล์การพูดของผู้ช่วย</h3>
        <p className="small muted">
          เปลี่ยนเฉพาะวิธีพูดในแชต ข้อเท็จจริง แหล่งอ้างอิง สิทธิ์ และมาตรฐานเอกสารยังเหมือนเดิม
          และไม่ได้สวมบทเป็นบุคคลจริง
        </p>
        <div className="style-grid" role="radiogroup" aria-label="สไตล์การพูดของผู้ช่วย">
          {styleCards.map(([id, label, summary]) => {
            const documented = id in INTERACTION_STYLES;
            const active = documented
              ? draft.interaction_style === id
              : draft.interaction_style === 'standard' && draft.personality === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={active}
                className="style-card"
                onClick={() =>
                  documented
                    ? set('interaction_style', id as InteractionStyleId)
                    : (() => {
                        dirtyRef.current = true;
                        setDraft((d) => ({
                          ...d,
                          personality: id as Personality,
                          interaction_style: 'standard',
                        }));
                      })()
                }
              >
                <strong>{label}</strong>
                <small>{summary}</small>
              </button>
            );
          })}
        </div>
        <div className="style-example" aria-live="polite">
          <strong>ตัวอย่างจากโจทย์เดียวกัน: ช่วยเตือนให้ตรวจเอกสารก่อนส่ง</strong>
          <p>{example(draft)}</p>
          <small>ตัวอย่างที่เตรียมไว้ ไม่มีการเรียก AI</small>
        </div>
        {draft.interaction_style === 'standard' && draft.personality === 'custom' && (
          <label>
            สไตล์ที่ต้องการ
            <input
              value={draft.assistant_tone}
              maxLength={300}
              placeholder="เช่น ตอบเป็นข้อ ๆ และสรุปสิ่งที่ต้องทำท้ายคำตอบ"
              onChange={(e) => set('assistant_tone', e.target.value)}
            />
          </label>
        )}
        <h3>สำเนียงภาษา</h3>
        <p className="small muted">ใช้ร่วมกับสไตล์ด้านบนได้</p>
        <div className="style-grid" role="radiogroup" aria-label="สำเนียงภาษา">
          {(
            [
              ['standard', 'ภาษาไทยมาตรฐาน', 'ไม่เพิ่มสำเนียงท้องถิ่น'],
              ...Object.values(LANGUAGE_STYLES).map((s) => [s.id, s.displayName, s.summary]),
              ['custom', 'กำหนดเอง', 'ระบุภาษาพูดหรือสำเนียงที่ต้องการ เช่น ภาษาใต้ อีสาน'],
            ] as [Draft['language_style'], string, string][]
          ).map(([id, label, summary]) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={draft.language_style === id}
              className="style-card"
              onClick={() => set('language_style', id)}
            >
              <strong>{label}</strong>
              <small>{summary}</small>
            </button>
          ))}
        </div>
        {draft.language_style === 'custom' && (
          <label>
            ภาษาพูดหรือสำเนียงที่ต้องการ
            <input
              value={draft.custom_language_style}
              maxLength={200}
              placeholder="เช่น ภาษาใต้ เป็นกันเอง แทรกคำเช่น หรอย, หลาด, นิ เฉพาะแชต"
              onChange={(e) => set('custom_language_style', e.target.value)}
            />
          </label>
        )}
        <div className="persona-summary" aria-label="สรุปบุคลิกผู้ช่วยที่ใช้งาน">
          <strong>บุคลิกที่ใช้งานจริงทันทีเมื่อบันทึก</strong>
          <p className="small muted meta">
            <span>
              ผู้ช่วย: <b>{draft.assistant_name || DEFAULT_ASSISTANT}</b>
            </span>{' '}
            <span>
              เรียกคุณว่า <b>{draft.display_name || data.user.name || 'พนักงาน STeP'}</b>
            </span>{' '}
            <span>
              สไตล์:{' '}
              <b>
                {draft.interaction_style !== 'standard'
                  ? INTERACTION_STYLES[draft.interaction_style].thaiName ||
                    INTERACTION_STYLES[draft.interaction_style].displayName
                  : PERSONALITIES[draft.personality].label}
              </b>
            </span>{' '}
            <span>
              สำเนียง:{' '}
              <b>
                {draft.language_style === 'northern-thai'
                  ? LANGUAGE_STYLES['northern-thai'].displayName
                  : draft.language_style === 'custom' && draft.custom_language_style
                    ? draft.custom_language_style
                    : draft.language_style === 'custom'
                      ? 'กำหนดเอง'
                      : 'ภาษาไทยมาตรฐาน'}
              </b>
            </span>{' '}
            <span>
              ภาษา:{' '}
              <b>
                {draft.chat_language === 'en'
                  ? 'English'
                  : draft.chat_language === 'th'
                    ? 'ไทย'
                    : 'อัตโนมัติ'}
              </b>
            </span>
          </p>
        </div>
        <p className="small muted">
          ชื่อเรียก ทีม และสไตล์นี้ส่งไปกับคำขอถึง AI เพื่อจัดถ้อยคำ{' '}
          {cloud
            ? 'ชื่อเรียกแสดงในรายชื่อคนออนไลน์ ส่วนสไตล์ผู้ดูแลองค์กรไม่เห็น'
            : 'ผู้ดูแลองค์กรไม่เห็นข้อมูลนี้'}
        </p>
      </div>
      <div className="settings-save">
        <button className="primary" disabled={busy || reading || !changed} onClick={() => void save()}>
          {busy ? <Busy label="" /> : <Check size={16} />}
          บันทึกโปรไฟล์และผู้ช่วย
        </button>
      </div>
    </>
  );
}
