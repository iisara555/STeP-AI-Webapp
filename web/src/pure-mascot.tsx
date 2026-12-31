import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type GREETINGS, MASCOT_ROOT, MascotTeam } from './team-mascot.ts';
import {
  duckFrame,
  duckPose,
  isSettled,
  POSE_KEYS,
  restPose,
  stillPose,
  type DuckPose,
  type MascotActivity,
} from './mascot-duck';

export type { MascotActivity } from './mascot-duck';

/** Below this height the mascot is an icon: bigger features, no shadow, and it only moves to say something. */
export const COMPACT_MASCOT = 40;

const clamp = (n: number) => Math.max(-1, Math.min(1, n));

/** Every value of the pose is a soft spring, so the body squashes and settles. Returns whether it still moves. */
function spring(pose: DuckPose, speed: DuckPose, target: DuckPose, seconds: number) {
  const steps = Math.max(1, Math.ceil(seconds / 0.02));
  const dt = seconds / steps;
  let moving = false;
  for (const key of POSE_KEYS) {
    for (let i = 0; i < steps; i++) {
      speed[key] += (230 * (target[key] - pose[key]) - 21 * speed[key]) * dt;
      pose[key] += speed[key] * dt;
    }
    if (Math.abs(target[key] - pose[key]) > 0.01 || Math.abs(speed[key]) > 0.1) moving = true;
  }
  pose.lie = clamp(Math.max(0, pose.lie));
  return moving;
}

/** What each SVG part shows for a pose. React draws the first one, the animation loop sets the rest. */
function attributes(pose: DuckPose, compact: boolean) {
  const f = duckFrame(pose, compact);
  const n = (value: number) => value.toFixed(1);
  const foot = (index: 0 | 1, front: boolean) => {
    const q = f.feet[index];
    return {
      cx: n(q.x),
      cy: n(q.y),
      rx: n(q.rx),
      ry: n(q.ry),
      transform: `rotate(${n(q.angle)} ${n(q.x)} ${n(q.y)})`,
      visibility: q.front === front ? 'visible' : 'hidden',
    };
  };
  const eye = (index: 0 | 1) => ({ cx: n(f.eyes[index][0]), cy: n(f.eyes[index][1]), r: f.eyeRadius });
  return {
    shadow: { cx: n(f.shadow.x), rx: n(f.shadow.rx) },
    // A small mascot keeps its hop inside the row it sits in.
    duck: {
      transform: `translate(0 ${n(compact ? pose.y * 0.3 : pose.y)}) rotate(${n(pose.tilt)} 130 222)`,
    },
    'left-foot-behind': foot(0, false),
    'right-foot-behind': foot(1, false),
    body: { d: f.body },
    'left-foot': foot(0, true),
    'right-foot': foot(1, true),
    'left-eye': eye(0),
    'right-eye': eye(1),
    bill: { d: f.bill },
  };
}

type StageProps = {
  width: number;
  height: number;
  activity?: MascotActivity;
};

export function LiveMascotStage({
  width,
  height,
  activity = 'idle',
  reaction,
}: StageProps & { reaction?: (typeof GREETINGS)[number][0] }) {
  const team = useContext(MascotTeam);
  const [failed, setFailed] = useState('');
  const pose = activity === 'greeting' && reaction ? reaction : activity;
  const base = `${MASCOT_ROOT}/${team}/${pose}`;
  if (!team || failed === base) {
    return <DuckMascotStage width={width} height={height} activity={activity} />;
  }
  return (
    <picture
      key={base}
      className="assistant-mascot-stage"
      data-mascot={team}
      data-mood={activity}
      data-size={height < COMPACT_MASCOT ? 'compact' : undefined}
      style={{ width, height }}
      aria-hidden="true"
    >
      <source type="image/webp" media="(prefers-reduced-motion: no-preference)" srcSet={base + '.webp'} />
      <img
        className="assistant-mascot-rig"
        src={base + '-still.webp'}
        alt=""
        draggable={false}
        onError={() => setFailed(base)}
      />
    </picture>
  );
}

/** One SVG, updated without a React render on every frame. Also available offline. */
function DuckMascotStage({ width, height, activity = 'idle' }: StageProps) {
  const compact = height < COMPACT_MASCOT;
  const stageRef = useRef<HTMLSpanElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const activityRef = useRef(activity);
  // A gesture starts from the resting duck; any other mood is already in its pose.
  const [start] = useState(() =>
    stillPose(activity === 'greeting' || activity === 'success' || activity === 'alert' ? 'idle' : activity),
  );
  const [first] = useState(() => attributes(start, compact));
  const poseRef = useRef<DuckPose>({ ...start });
  useLayoutEffect(() => {
    activityRef.current = activity;
  }, [activity]);

  useEffect(() => {
    const stage = stageRef.current;
    const svg = svgRef.current;
    if (!stage || !svg) return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const parts = new Map(
      Array.from(svg.querySelectorAll('[data-part]'), (node) => [node.getAttribute('data-part'), node]),
    );
    const pose = poseRef.current;
    const speed = Object.fromEntries(POSE_KEYS.map((key) => [key, 0])) as DuckPose;
    let frame = 0;
    let mood = activityRef.current;
    let changed = performance.now();
    let previous = changed;
    let lookX = 0,
      lookY = 0;
    let visible = true;
    const draw = () => {
      for (const [name, values] of Object.entries(attributes(pose, compact)))
        for (const [key, value] of Object.entries(values)) parts.get(name)?.setAttribute(key, String(value));
    };
    const animate = (now: number) => {
      frame = 0;
      if (document.hidden || !visible || media.matches) return;
      if (mood !== activityRef.current) {
        mood = activityRef.current;
        changed = now;
      }
      const t = Math.max(0, (now - changed) / 1000);
      // At icon size a looping idle beside the task list reads as noise: come to rest, then stop drawing.
      const resting = compact && isSettled(mood, t);
      const target = resting ? restPose(mood) : duckPose(mood, t, lookX, lookY);
      const moving = spring(pose, speed, target, Math.max(0, Math.min(50, now - previous)) / 1000);
      previous = now;
      draw();
      if (moving || !resting) frame = requestAnimationFrame(animate);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      if (document.hidden || !visible) return;
      if (media.matches) {
        mood = activityRef.current;
        Object.assign(pose, stillPose(mood));
        POSE_KEYS.forEach((key) => (speed[key] = 0));
        draw();
      } else {
        previous = performance.now();
        frame = requestAnimationFrame(animate);
      }
    };
    // A reduced-motion state change must update the pose without starting an animation; an icon-size mascot that
    // came to rest starts its loop again here.
    const moodObserver = new MutationObserver(() => {
      if (media.matches || !frame) sync();
    });
    moodObserver.observe(stage, { attributes: true, attributeFilter: ['data-mood'] });
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver(([entry]) => {
            visible = entry.isIntersecting;
            sync();
          });
    observer?.observe(stage);
    const pointer = (event: PointerEvent) => {
      if (compact || !visible || document.hidden || media.matches || event.pointerType === 'touch') return;
      const r = stage.getBoundingClientRect();
      lookX = clamp((event.clientX - r.left - r.width / 2) / 160);
      lookY = clamp((event.clientY - r.top - r.height / 2) / 120);
    };
    const reset = () => {
      lookX = 0;
      lookY = 0;
    };
    window.addEventListener('pointermove', pointer, { passive: true });
    window.addEventListener('blur', reset);
    document.addEventListener('visibilitychange', sync);
    media.addEventListener('change', sync);
    sync();
    return () => {
      cancelAnimationFrame(frame);
      moodObserver.disconnect();
      observer?.disconnect();
      window.removeEventListener('pointermove', pointer);
      window.removeEventListener('blur', reset);
      document.removeEventListener('visibilitychange', sync);
      media.removeEventListener('change', sync);
    };
  }, [compact]);

  return (
    <span
      ref={stageRef}
      className="assistant-mascot-stage"
      data-mood={activity}
      data-size={compact ? 'compact' : undefined}
      style={{ width, height }}
      aria-hidden="true"
    >
      <svg
        ref={svgRef}
        className="assistant-mascot-rig"
        viewBox={compact ? '38 34 184 194' : '0 -4 260 236'}
        focusable="false"
      >
        {!compact && (
          <ellipse data-part="shadow" className="mascot-shadow" cy="224" ry="6" {...first.shadow} />
        )}
        <g data-part="duck" {...first.duck}>
          <ellipse data-part="left-foot-behind" className="mascot-bill" {...first['left-foot-behind']} />
          <ellipse data-part="right-foot-behind" className="mascot-bill" {...first['right-foot-behind']} />
          <path data-part="body" className="mascot-body" {...first.body} />
          <ellipse data-part="left-foot" className="mascot-bill" {...first['left-foot']} />
          <ellipse data-part="right-foot" className="mascot-bill" {...first['right-foot']} />
          <circle data-part="left-eye" className="mascot-ink" {...first['left-eye']} />
          <circle data-part="right-eye" className="mascot-ink" {...first['right-eye']} />
          <path data-part="bill" className="mascot-bill" {...first.bill} />
        </g>
      </svg>
    </span>
  );
}
