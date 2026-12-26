import { useEffect, useState } from 'react';
import { Check, Circle, ListChecks, LoaderCircle, OctagonAlert, Play } from 'lucide-react';
import { MessageSquare } from './icons.tsx';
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
 * The conversation's draft or approved plan, ticked off live while the AI works through it
 * (Desktop's WorkPlanCard, src/work-plan.tsx). Draft plans support per-step comments,
 * revision, and explicit approval before execution.
 */
export function WorkPlanChecklist({
  plan,
  running,
  careful = false,
  onContinue,
  onApproveAndExecute,
  onComment,
  onRevise,
}: {
  plan: WorkPlanView;
  running: boolean;
  /** Effort is High or above: the plan may go on longer by itself (continuationProfile deep). */
  careful?: boolean;
  onContinue: () => void;
  onApproveAndExecute?: () => Promise<void> | void;
  onComment?: (taskIndex: number, comment: string) => Promise<void> | void;
  onRevise?: (hasComments: boolean) => void;
}) {
  const draft = !plan.approvedAt;
  const done = plan.tasks.filter((task) => task.status === 'done').length;
  const open = plan.tasks.some((task) => task.status === 'todo' || task.status === 'doing');
  const blocked = plan.tasks.some((task) => task.status === 'blocked');
  const hasComments = plan.tasks.some((task) => Boolean(task.comment?.trim()));
  const continuable = open || blocked;
  const shouldOpen = draft || continuable;
  const [expanded, setExpanded] = useState(shouldOpen);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [draftComment, setDraftComment] = useState('');
  const [savingComment, setSavingComment] = useState(false);

  useEffect(() => setExpanded(shouldOpen), [shouldOpen, plan.approvedAt]);

  const working = running || plan.run?.status === 'running';

  const startComment = (index: number, current = '') => {
    setEditingIndex(index);
    setDraftComment(current);
  };

  const commitComment = async (index: number, text: string) => {
    if (!onComment || savingComment) return;
    setSavingComment(true);
    try {
      await onComment(index, text);
      setEditingIndex(null);
      setDraftComment('');
    } finally {
      setSavingComment(false);
    }
  };

  return (
    <details className="work-plan" open={expanded} onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>
        <ListChecks size={16} aria-hidden="true" />
        <strong>{draft ? 'ร่างแผนงาน' : 'แผนงาน'}</strong>
        <span className="muted">
          {draft ? `${plan.tasks.length} ขั้น รอตรวจและอนุมัติ` : `${done}/${plan.tasks.length}`}
        </span>
      </summary>
      {!draft && (
        // One thin bar under the title says how far the plan has got (the idea of affectUI's Progress Tracker).
        <div
          className={'work-plan-bar' + (blocked ? ' blocked' : '')}
          role="progressbar"
          aria-label="ความคืบหน้าของแผน"
          aria-valuemin={0}
          aria-valuemax={plan.tasks.length}
          aria-valuenow={done}
        >
          <span style={{ width: `${(done / Math.max(1, plan.tasks.length)) * 100}%` }} />
        </div>
      )}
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
              {task.comment && (
                <small className="work-plan-comment">
                  <MessageSquare size={12} aria-hidden="true" />
                  {task.comment}
                </small>
              )}
              {editingIndex === index && (
                <div className="work-plan-comment-box">
                  <textarea
                    rows={2}
                    maxLength={500}
                    placeholder="ระบุหมายเหตุหรือสิ่งที่อยากปรับในขั้นตอนนี้…"
                    value={draftComment}
                    disabled={savingComment}
                    onChange={(e) => setDraftComment(e.target.value)}
                  />
                  <div>
                    <button
                      type="button"
                      className="primary"
                      disabled={savingComment}
                      onClick={() => void commitComment(index, draftComment)}
                    >
                      บันทึกหมายเหตุ
                    </button>
                    {task.comment && (
                      <button
                        type="button"
                        className="quiet"
                        disabled={savingComment}
                        onClick={() => void commitComment(index, '')}
                      >
                        ลบ
                      </button>
                    )}
                    <button
                      type="button"
                      className="quiet"
                      disabled={savingComment}
                      onClick={() => setEditingIndex(null)}
                    >
                      ยกเลิก
                    </button>
                  </div>
                </div>
              )}
            </span>
            {onComment && !working && task.status !== 'done' && editingIndex !== index && (
              <button
                type="button"
                className="quiet work-plan-comment-button"
                aria-label={
                  task.comment ? `แก้หมายเหตุขั้นที่ ${index + 1}` : `เพิ่มหมายเหตุขั้นที่ ${index + 1}`
                }
                title={task.comment ? 'แก้หมายเหตุ' : 'เพิ่มหมายเหตุ'}
                onClick={() => startComment(index, task.comment || '')}
              >
                <MessageSquare size={13} aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ol>
      {/* While it runs, the bar and the turning step already say so; the line stays to say how a run ended. */}
      {plan.run && plan.run.status !== 'running' && (
        <p role="status" className="small muted">
          {RUN_STATUS[plan.run.status]} (รอบ {plan.run.rounds}/{plan.run.maxRounds})
        </p>
      )}
      {!working && (draft || continuable) && (
        <div className="work-plan-actions">
          {draft ? (
            <>
              {onApproveAndExecute && (
                <button
                  type="button"
                  className="primary work-plan-run"
                  onClick={() => void onApproveAndExecute()}
                >
                  <Play size={14} aria-hidden="true" />
                  อนุมัติและเริ่มทำตามแผน
                </button>
              )}
              {onRevise && (
                <button type="button" className="quiet work-plan-run" onClick={() => onRevise(hasComments)}>
                  {hasComments ? 'ปรับแผนตามหมายเหตุ' : 'ขอแก้แผน'}
                </button>
              )}
            </>
          ) : (
            <>
              <button type="button" className="work-plan-run" onClick={onContinue}>
                <Play size={14} aria-hidden="true" />
                ทำต่อตามแผน
              </button>
              {hasComments && onRevise && (
                <button type="button" className="quiet work-plan-run" onClick={() => onRevise(true)}>
                  ปรับแผนตามหมายเหตุ
                </button>
              )}
            </>
          )}
        </div>
      )}
      {draft ? (
        <p className="work-plan-hint small muted">
          ตรวจขั้นตอนและเพิ่มหมายเหตุในแต่ละข้อได้ก่อนกดอนุมัติ หรือขอปรับแผนใหม่ก่อนลงมือทำ
        </p>
      ) : (
        continuable &&
        !working && (
          <p className="work-plan-hint small muted">
            {open
              ? `ทำต่อได้ครั้งละไม่เกิน ${careful ? '8 รอบ / 30 นาที' : '3 รอบ / 10 นาที'}`
              : 'ข้อที่ติดรอคุณ: ตอบในแชตหรือทำส่วนของคุณก่อน แล้วกดทำต่อ'}
          </p>
        )
      )}
    </details>
  );
}
