import { Check, Circle, ListChecks, LoaderCircle, OctagonAlert, Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { WorkPlanView } from './host.ts';

const RUN_STATUS: Record<NonNullable<WorkPlanView['run']>['status'], string> = {
  running: 'กำลังทำตามแผน',
  completed: 'ทำครบตามแผนแล้ว',
  blocked: 'มีขั้นที่รอคุณหรือผู้มีอำนาจ',
  budget: 'หยุดเมื่อครบรอบหรือเวลาที่กำหนด',
  paused: 'พักไว้',
  interrupted: 'งานถูกขัดจังหวะ',
};

/**
 * The conversation's approved plan, ticked off live while the AI works through it (Desktop's WorkPlanCard, src/work-plan.tsx,
 * and its styles). Tasks left open after an automatic run go on with "ทำต่อตามแผน".
 */
export function WorkPlanChecklist({
  plan,
  running,
  onContinue,
}: {
  plan: WorkPlanView;
  running: boolean;
  onContinue: () => void;
}) {
  const done = plan.tasks.filter((task) => task.status === 'done').length;
  const open = plan.tasks.some((task) => task.status === 'todo' || task.status === 'doing');
  // A blocked task waits for the employee (an answer, an approval); once given, "ทำต่อตามแผน" picks it up again.
  const blocked = plan.tasks.some((task) => task.status === 'blocked');
  const continuable = open || blocked;
  const [expanded, setExpanded] = useState(continuable);
  useEffect(() => setExpanded(continuable), [continuable, plan.approvedAt]);
  const working = running || plan.run?.status === 'running';
  return (
    <details className="work-plan" open={expanded} onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>
        <ListChecks size={16} aria-hidden="true" />
        <strong>แผนงาน</strong>
        <span className="muted">
          เสร็จ {done}/{plan.tasks.length}
        </span>
      </summary>
      {plan.goal && <p className="work-plan-goal">{plan.goal}</p>}
      <ol>
        {plan.tasks.map((task, index) => (
          <li key={index} className={task.status}>
            {task.status === 'done' ? (
              <Check size={15} aria-label="เสร็จแล้ว" />
            ) : task.status === 'doing' ? (
              <LoaderCircle size={15} className="spin" aria-label="กำลังทำ" />
            ) : task.status === 'blocked' ? (
              <OctagonAlert size={15} aria-label="ติดอยู่" />
            ) : (
              <Circle size={15} aria-label="ยังไม่เริ่ม" />
            )}
            <span>
              {task.title}
              {task.note && <small>{task.note}</small>}
            </span>
          </li>
        ))}
      </ol>
      {plan.run && (
        <p role="status" className="small muted">
          {RUN_STATUS[plan.run.status]} · รอบ {plan.run.rounds}/{plan.run.maxRounds}
        </p>
      )}
      {continuable && !working && (
        <div className="work-plan-actions">
          <button type="button" className="work-plan-run" onClick={onContinue}>
            <Play size={14} aria-hidden="true" />
            ทำต่อตามแผน
          </button>
        </div>
      )}
      {continuable && (
        <p className="work-plan-hint small muted">
          {open
            ? 'ทำต่อได้ครั้งละไม่เกิน 3 รอบ / 10 นาที'
            : 'ข้อที่ติดรอคุณ: ตอบในแชตหรือทำส่วนของคุณก่อน แล้วกดทำต่อ'}
        </p>
      )}
    </details>
  );
}
