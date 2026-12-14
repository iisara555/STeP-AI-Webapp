import { useEffect, useLayoutEffect, useRef } from 'react';

export type MascotActivity = 'idle' | 'greeting' | 'thinking' | 'working' | 'success' | 'sleep' | 'alert';

const neutral = { x: 0, y: 0, r: 0, sx: 1, sy: 1, l: 0, e: 0, gx: 0, gy: 0, ex: 1, ey: 1, er: 0, h: 0, c: 0 };
type Pose = typeof neutral;
const keys = Object.keys(neutral) as (keyof Pose)[];
const sin = Math.sin;
const clamp = (n: number, max: number) => Math.max(-max, Math.min(max, n));

// A single eased gesture with a still pose on either side.
function pulse(t: number, start: number, duration: number) {
  const phase = (t - start) / duration;
  return phase > 0 && phase < 1 ? sin(Math.PI * phase) ** 2 : 0;
}

// Lids close quickly, pause briefly, then open more gently.
function eyelidScale(elapsed: number) {
  const cycle = elapsed % 8.1;
  const t = cycle >= 6.7 ? cycle - 6.7 : cycle - 2.1;
  if (t < 0 || t >= 0.22) return 1;
  const open = t < 0.07 ? 1 - t / 0.07 : Math.max(0, (t - 0.09) / 0.13);
  return 0.07 + 0.93 * open * open * (3 - 2 * open);
}

function targetPose(mood: MascotActivity, t: number, px: number, py: number, reduced: boolean): Pose {
  if (reduced) {
    return {
      ...neutral,
      h: Number(mood === 'success'),
      c: Number(mood === 'sleep'),
      gy: mood === 'thinking' ? -10 : 0,
      ey: mood === 'working' ? 0.65 : mood === 'alert' ? 1.35 : 1,
      er: mood === 'working' ? 12 : 0,
    };
  }
  const breath = sin(t * 1.8);
  const p = { ...neutral, gx: px, gy: py, sx: 1 - 0.014 * breath, sy: 1 + 0.021 * breath };
  p.l = 3 * sin(t * 1.8 - 0.35);
  p.e = -2.5 * sin(t * 1.8 - 0.52);
  switch (mood) {
    case 'idle':
      break;
    case 'greeting':
      p.r = -5 - 7 * pulse(t, 0, 0.85);
      p.l += 12 + 23 * pulse(t, 0.09, 0.63) + 10 * pulse(t, 0.76, 0.48);
      p.e -= 4 + 6 * pulse(t, 0.15, 0.8);
      p.ey = 1.08;
      p.gy -= 3;
      break;
    case 'thinking': {
      // Look first; shift weight a moment later and hold the thought.
      const glance = (time: number) => Math.tanh(2.3 * sin(time * 1.05));
      const lean = glance(t - 0.18);
      p.r = 7 * lean;
      p.x = 3 * lean;
      p.l += 10 * Math.max(0, lean);
      p.e -= 9 * Math.max(0, -lean);
      p.gx = 11 * glance(t);
      p.gy = -9;
      break;
    }
    case 'working': {
      // Two small nods and a rest. The ears follow the weight shift.
      const cycle = t % 2.8;
      const nod = (time: number) => pulse(time, 0.12, 0.7) + 0.65 * pulse(time, 1, 0.55);
      const weight = nod(cycle);
      p.r = 3 + 5 * weight;
      p.sx += 0.027 * weight;
      p.sy -= 0.04 * weight;
      p.l += 8 * nod(cycle - 0.1);
      p.e -= 6 * nod(cycle - 0.15);
      p.ey = 0.8;
      p.er = 6;
      p.gx = 3;
      p.gy = 3 + 3 * weight;
      break;
    }
    case 'success': {
      // Load the feet, lift into a single arc, then absorb the landing.
      const tuck = pulse(t, 0, 0.23) + 0.75 * pulse(t, 0.75, 0.32);
      const flight = Math.min(1, Math.max(0, (t - 0.23) / 0.52));
      const lift = 4 * flight * (1 - flight);
      p.y = -32 * lift;
      p.r = -5 * lift;
      p.sx += 0.12 * tuck - 0.05 * lift;
      p.sy += 0.08 * lift - 0.14 * tuck;
      p.l += 20 * pulse(t, 0.31, 0.58) - 5 * pulse(t, 0.9, 0.34);
      p.e -= 17 * pulse(t, 0.35, 0.57) - 4 * pulse(t, 0.94, 0.33);
      p.h = 1;
      p.gx = 0;
      p.gy = 0;
      break;
    }
    case 'alert': {
      const perk = pulse(t, 0, 0.52);
      p.r = -3 - 4 * perk;
      p.sy += 0.05 + 0.06 * perk;
      p.sx -= 0.03;
      p.l += 26 + 13 * pulse(t, 0.07, 0.55);
      p.e -= 23 + 11 * pulse(t, 0.11, 0.56);
      p.ex = 1.1;
      p.ey = 1.23;
      p.gx = 0;
      p.gy = -3;
      break;
    }
    case 'sleep': {
      const slowBreath = sin(t * 1.35);
      p.sx = 1.12 - 0.018 * slowBreath;
      p.sy = 0.81 + 0.035 * slowBreath;
      p.y = 4;
      p.l = -9 + 2 * sin(t * 1.35 - 0.4);
      p.e = 10 - 2 * sin(t * 1.35 - 0.55);
      p.c = 1;
      p.gx = 0;
      p.gy = 0;
      break;
    }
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
  useLayoutEffect(() => {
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
    const blinkStart = changed;
    let px = 0,
      py = 0;
    let visible = true;
    const q = poseRef.current;
    const draw = (lid = 1) => {
      jump.setAttribute('transform', `translate(${q.x} ${q.y})`);
      body.setAttribute(
        'transform',
        `translate(130 199) rotate(${q.r}) scale(${q.sx} ${q.sy}) translate(-130 -199)`,
      );
      leftEar.setAttribute('transform', `rotate(${q.l} 94 66)`);
      rightEar.setAttribute('transform', `rotate(${q.e} 166 66)`);
      face.setAttribute('transform', `translate(${q.gx} ${q.gy})`);
      leftEye.setAttribute('transform', `translate(102 119) rotate(${q.er}) scale(${q.ex} ${q.ey * lid})`);
      rightEye.setAttribute('transform', `translate(158 119) rotate(${-q.er}) scale(${q.ex} ${q.ey * lid})`);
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
      draw(eyelidScale((now - blinkStart) / 1000));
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
