import { useEffect, useRef } from 'react';

export type MascotActivity = 'idle' | 'greeting' | 'thinking' | 'working' | 'success' | 'sleep' | 'alert';

const neutral = { x: 0, y: 0, r: 0, sx: 1, sy: 1, l: 0, e: 0, gx: 0, gy: 0, ex: 1, ey: 1, er: 0, h: 0, c: 0 };
type Pose = typeof neutral;
const keys = Object.keys(neutral) as (keyof Pose)[];
const sin = Math.sin;
const clamp = (n: number, max: number) => Math.max(-max, Math.min(max, n));

function targetPose(mood: MascotActivity, t: number, px: number, py: number, reduced: boolean): Pose {
  const p = { ...neutral, gx: px, gy: py };
  const blink = Math.pow(Math.max(0, 1 - Math.abs((t % 4.3) - 3.9) / 0.11), 2);
  switch (mood) {
    case 'idle':
      p.sy = 1 + 0.045 * sin(t * 2.5);
      p.sx = 1 - 0.04 * sin(t * 2.5);
      p.l = 8 * sin(t * 2.5 - 0.6);
      p.e = -p.l;
      p.ey = 1 - 0.94 * blink;
      break;
    case 'greeting':
      p.r = -19 + 6 * sin(t * 3);
      p.sy = 1.12;
      p.l = 44 + 9 * sin(t * 4);
      p.e = -12;
      p.ex = 1.12;
      p.ey = 1.2 - 0.9 * blink;
      p.gy = -6 + py;
      break;
    case 'thinking': {
      const a = sin(t * 2.5);
      p.r = 19 * a;
      p.x = 9 * a;
      p.l = 32 * Math.max(0, a);
      p.e = -32 * Math.max(0, -a);
      p.gx = 17 * sin(t * 1.8);
      p.gy = -16;
      p.ey = 0.95 - 0.85 * blink;
      break;
    }
    case 'working': {
      const a = sin(t * 10);
      p.x = 13 * a;
      p.y = -13 * Math.abs(a);
      p.r = 16 * a;
      p.sx = 1 + 0.15 * a;
      p.sy = 1 - 0.14 * a;
      p.l = 40 * sin(t * 10 - 0.7);
      p.e = -40 * sin(t * 10 + 0.7);
      p.ey = 0.65;
      p.er = 12;
      p.gx = 0;
      p.gy = 6;
      break;
    }
    case 'success': {
      // A finite celebration, not an endless attention-grabbing loop.
      const a = t < 2.3 ? Math.abs(sin(t * 5.4)) : 0;
      p.y = -49 * Math.pow(a, 1.3);
      p.sx = 1.12 - 0.26 * a;
      p.sy = 0.9 + 0.34 * a;
      p.r = t < 2.3 ? 13 * sin(t * 5.4) : 3 * sin(t * 2);
      p.l = 50 * a;
      p.e = -50 * a;
      p.h = 1;
      p.gx = 0;
      p.gy = 0;
      break;
    }
    case 'alert': {
      const a = Math.exp(-t * 0.65) * sin(t * 19);
      p.x = 20 * a;
      p.r = 18 * a;
      p.sy = 1.14 + 0.16 * a;
      p.sx = 0.91 - 0.12 * a;
      p.l = 52 + 12 * a;
      p.e = -52 - 12 * a;
      p.ex = 1.23;
      p.ey = 1.45 - 0.8 * blink;
      p.gx = 0;
      p.gy = 0;
      break;
    }
    case 'sleep':
      p.sx = 1.18 + 0.045 * sin(t * 2);
      p.sy = 0.72 - 0.045 * sin(t * 2);
      p.y = 6;
      p.l = -12;
      p.e = 12;
      p.c = 1;
      p.gx = 0;
      p.gy = 0;
      break;
  }
  if (reduced) {
    return {
      ...neutral,
      h: p.h,
      c: p.c,
      gy: mood === 'thinking' ? -10 : 0,
      ey: mood === 'working' ? 0.65 : mood === 'alert' ? 1.35 : 1,
      er: mood === 'working' ? 12 : 0,
    };
  }
  return p;
}

/** V.05 Pure Motion: one vector, flat fills, no props, no image assets or per-frame React renders. */
export function LiveMascotStage({
  width,
  height,
  activity = 'idle',
}: {
  width: number;
  height: number;
  activity?: MascotActivity;
}) {
  const stageRef = useRef<HTMLSpanElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const activityRef = useRef(activity);
  const poseRef = useRef<Pose>({ ...neutral });
  useEffect(() => {
    activityRef.current = activity;
  }, [activity]);

  useEffect(() => {
    const stage = stageRef.current;
    const svg = svgRef.current;
    if (!stage || !svg) return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const part = (name: string) => svg.querySelector<SVGGElement>('[data-part="' + name + '"]')!;
    const jump = part('jump'),
      body = part('body'),
      leftEar = part('left-ear'),
      rightEar = part('right-ear');
    const face = part('face'),
      leftEye = part('left-eye'),
      rightEye = part('right-eye');
    const happy = part('happy'),
      closed = part('closed');
    let frame = 0;
    let mood = activityRef.current;
    let changed = performance.now();
    let previous = changed;
    let px = 0,
      py = 0;
    let visible = true;
    const q = poseRef.current;
    const draw = () => {
      jump.setAttribute('transform', `translate(${q.x} ${q.y})`);
      body.setAttribute(
        'transform',
        `translate(130 199) rotate(${q.r}) scale(${q.sx} ${q.sy}) translate(-130 -199)`,
      );
      leftEar.setAttribute('transform', `rotate(${q.l} 94 66)`);
      rightEar.setAttribute('transform', `rotate(${q.e} 166 66)`);
      face.setAttribute('transform', `translate(${q.gx} ${q.gy})`);
      leftEye.setAttribute('transform', `translate(102 119) rotate(${q.er}) scale(${q.ex} ${q.ey})`);
      rightEye.setAttribute('transform', `translate(158 119) rotate(${-q.er}) scale(${q.ex} ${q.ey})`);
      const open = String(Math.max(0, 1 - q.h - q.c));
      leftEye.setAttribute('opacity', open);
      rightEye.setAttribute('opacity', open);
      happy.setAttribute('opacity', String(q.h));
      closed.setAttribute('opacity', String(q.c));
    };
    const animate = (now: number) => {
      frame = 0;
      if (document.hidden || !visible || media.matches) return;
      if (mood !== activityRef.current) {
        mood = activityRef.current;
        changed = now;
      }
      const p = targetPose(mood, (now - changed) / 1000, px, py, false);
      const k = 1 - Math.exp(-Math.min(50, now - previous) / 72);
      previous = now;
      keys.forEach((key) => (q[key] += (p[key] - q[key]) * k));
      draw();
      frame = requestAnimationFrame(animate);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      if (document.hidden || !visible) return;
      if (media.matches) {
        Object.assign(q, targetPose(activityRef.current, 0, 0, 0, true));
        draw();
      } else {
        previous = performance.now();
        frame = requestAnimationFrame(animate);
      }
    };
    // A reduced-motion state change must update the pose without starting an animation.
    const moodObserver = new MutationObserver(() => {
      if (media.matches) sync();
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
      if (!visible || document.hidden || media.matches || event.pointerType === 'touch') return;
      const r = stage.getBoundingClientRect();
      px = clamp((event.clientX - r.left - r.width / 2) / 12, 13);
      py = clamp((event.clientY - r.top - r.height / 2) / 12, 9);
    };
    const reset = () => {
      px = 0;
      py = 0;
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
  }, []);

  return (
    <span
      ref={stageRef}
      className="assistant-mascot-stage"
      data-mood={activity}
      style={{ width, height }}
      aria-hidden="true"
    >
      <svg ref={svgRef} className="assistant-mascot-rig" viewBox="0 26 260 210" focusable="false">
        <g data-part="jump">
          <g data-part="body">
            <g fill="#FFC600">
              <g data-part="left-ear">
                <path d="M123 48 C85 38 60 65 32 102 C9 132 3 153 20 167 C39 183 64 167 79 141 L109 82Z" />
              </g>
              <g data-part="right-ear">
                <path d="M137 48 C175 38 200 65 228 102 C251 132 257 153 240 167 C221 183 196 167 181 141 L151 82Z" />
              </g>
              <path d="M130 43 C87 43 53 77 57 132 L58 153 C58 174 67 185 80 192 C83 215 114 219 123 196 L137 196 C146 219 177 215 180 192 C193 185 202 174 202 153 L203 132 C207 77 173 43 130 43Z" />
            </g>
            <g data-part="face">
              <g data-part="left-eye" transform="translate(102 119)">
                <ellipse rx="13.5" ry="21" fill="#202020" />
                <circle cx="-4.4" cy="-8" r="4.5" fill="#fff" />
                <circle cx="4.5" cy="6" r="1.7" fill="#fff" />
              </g>
              <g data-part="right-eye" transform="translate(158 119)">
                <ellipse rx="13.5" ry="21" fill="#202020" />
                <circle cx="-4.4" cy="-8" r="4.5" fill="#fff" />
                <circle cx="4.5" cy="6" r="1.7" fill="#fff" />
              </g>
              <g
                data-part="happy"
                opacity="0"
                stroke="#202020"
                strokeWidth="8"
                fill="none"
                strokeLinecap="round"
              >
                <path d="M89 128 Q102 103 115 128 M145 128 Q158 103 171 128" />
              </g>
              <g
                data-part="closed"
                opacity="0"
                stroke="#202020"
                strokeWidth="7"
                fill="none"
                strokeLinecap="round"
              >
                <path d="M90 119 Q102 136 114 119 M146 119 Q158 136 170 119" />
              </g>
            </g>
          </g>
        </g>
      </svg>
    </span>
  );
}
