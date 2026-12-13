import { preferredFormat, recommendWork, type Note, type WorkItem } from './assistant-work.ts';
export type WorkContext = { tasks: WorkItem[]; notes: Note[]; scope: string; openTask: (id: string) => void };
export function WorkAdvice({
  work,
  brief,
  now,
  manual = false,
}: {
  work: WorkContext;
  brief: Parameters<typeof recommendWork>[2];
  now: number;
  manual?: boolean;
}) {
  const notes = work.notes;
  const items = recommendWork(work.tasks, notes ?? [], brief, now);
  if (!items.length)
    return manual ? <p className="muted small">{'ยังไม่พบงานหรือความจำที่เกี่ยวข้อง'}</p> : null;
  const advice = {
    attachment: 'ตรวจว่าไฟล์ตรงกับที่ผู้ส่งขอและเป็นฉบับล่าสุดก่อนตอบ',
    meeting: 'เทียบเวลากับปฏิทิน แล้วเสนอช่วงเวลาสำรองในอีเมล',
    approval: 'สรุปเรื่องที่รออนุมัติ ระบุผู้ตัดสินใจและแนบเอกสารอ้างอิง',
    deadline: 'ตรวจวันครบกำหนดในอีเมล แล้วระบุวันที่จะส่งงานได้',
    notification: 'ตรวจช่องทางติดต่อในอีเมลก่อนตอบ ที่อยู่นี้อาจไม่รับข้อความ',
    reply: 'สรุปคำขอ ตอบทีละประเด็น แล้วตรวจผู้รับก่อนส่ง',
  };
  const render = ({ task, note, mail, action }: (typeof items)[number]) => {
    const approval = task.status === 'approval',
      waiting = task.status === 'waiting',
      review = task.status === 'review' || task.hasDraft;
    const format = preferredFormat(note);
    const style =
      format === 'bullets'
        ? 'ลองแยกประเด็นที่ต้องตอบเป็นข้อสั้น ๆ'
        : format === 'table'
          ? 'ลองจัดประเด็นและผู้รับผิดชอบเป็นตาราง'
          : format === 'brief'
            ? 'เริ่มด้วยข้อสรุปสั้น ๆ แล้วค่อยให้รายละเอียด'
            : undefined;
    const status = !task.id
      ? 'จากความจำของคุณ'
      : approval
        ? 'รอคุณตรวจสิทธิ์'
        : waiting
          ? 'รอข้อมูลจากคุณ'
          : review
            ? 'รอคุณตรวจร่าง'
            : 'งานที่ยังทำไม่เสร็จ';
    const tip = approval
      ? 'ตรวจสิ่งที่ขอทำและขอบเขตข้อมูลก่อนอนุญาต'
      : action
        ? advice[action]
        : waiting
          ? 'เปิดงานเพื่อดูคำถามล่าสุด แล้วเติมข้อมูลที่ขาด'
          : review
            ? 'เช็กชื่อ วันที่ และตัวเลขในร่างก่อนนำไปใช้'
            : note
              ? 'ก่อนทำต่อ ลองทบทวนสิ่งที่บันทึกไว้สำหรับเรื่องนี้'
              : 'เปิดดูขั้นตอนล่าสุด แล้วเลือกว่าจะทำต่อหรือตรวจสิ่งที่ติดอยู่';
    return (
      <article className="assistant-work-item" key={task.id}>
        <div className="assistant-work-top">
          <div>
            <small>{status}</small>
            <strong>{task.title}</strong>
          </div>
          {task.id && (
            <button className="quiet small" type="button" onClick={() => work.openTask(task.id)}>
              {'เปิดงานเดิม'}
            </button>
          )}
        </div>
        {mail && (
          <details key={'mail-' + mail.subject}>
            <summary>
              {'อีเมลที่อาจเกี่ยวข้อง'} · {mail.subject}
            </summary>
            <small>{'เทียบจากชื่องานกับหัวข้อหรือข้อความบางส่วนในอีเมล'}</small>
            <p>
              {mail.from}
              {mail.snippet && ' · ' + mail.snippet}
            </p>
          </details>
        )}
        <p>
          {tip}
          {style && ' ' + style}
        </p>
        {note && (
          <details key={'memory-' + note.title}>
            <summary>
              {'ความจำที่เกี่ยวข้อง'} · {note.title}
            </summary>
            <p>{note.body}</p>
          </details>
        )}
      </article>
    );
  };
  return (
    <section className="assistant-work" aria-label={'ต่อจากงานของคุณ'}>
      <h3>{'ต่อจากงานของคุณ'}</h3>
      {render(items[0])}
      {items.length > 1 && (
        <details>
          <summary>
            {'งานอื่นที่ควรติดตาม'} ({items.length - 1})
          </summary>
          {items.slice(1).map(render)}
        </details>
      )}
    </section>
  );
}
