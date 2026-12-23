import { useEffect, useLayoutEffect, useRef } from 'react';

export type MascotActivity = 'idle' | 'greeting' | 'thinking' | 'working' | 'success' | 'sleep' | 'alert';

/** Below this height the mascot is an icon: shorter ears, bigger eyes, no shadow, and it only moves to say something. */
export const COMPACT_MASCOT = 40;
// At icon size a resting mascot holds still; a looping idle beside the task list reads as noise.
const rests = (mood: MascotActivity) => mood === 'idle' || mood === 'sleep';

const neutral = { x: 0, y: 0, r: 0, sx: 1, sy: 1, l: 0, e: 0, gx: 0, gy: 0, ex: 1, ey: 1, er: 0, h: 0, c: 0 };
type Pose = typeof neutral;
const keys = Object.keys(neutral) as (keyof Pose)[];
const sin = Math.sin;
const clamp = (n: number, max: number) => Math.max(-max, Math.min(max, n));

// One bounded impulse, used for the ear wave, blink and landing in the motion preview.
function bump(t: number, center: number, radius: number) {
  return Math.max(0, 1 - ((t - center) / radius) ** 2) ** 2;
}

function targetPose(mood: MascotActivity, t: number, px: number, py: number, reduced: boolean): Pose {
  if (reduced) {
    return {
      ...neutral,
      h: Number(mood === 'success' || mood === 'greeting'),
      c: Number(mood === 'sleep'),
      gy: mood === 'thinking' ? -10 : 0,
      ey: mood === 'working' ? 0.65 : mood === 'alert' ? 1.35 : 1,
      er: mood === 'working' ? 12 : 0,
    };
  }
  const wave = sin(t * 2.5);
  const p = { ...neutral, sx: 1 - 0.018 * wave, sy: 1 + 0.027 * wave, l: 4 * wave, e: -4 * wave };
  switch (mood) {
    case 'idle':
      p.e += 18 * bump(t % 4, 1, 0.23) - 11 * bump(t % 4, 1.26, 0.21);
      p.gx = px || 6 * wave;
      p.gy = py;
      break;
    case 'greeting': {
      const turn = bump(t, 1.05, 1.1);
      const ear = bump(t, 0.75, 0.71);
      p.r = -10 * turn + 6 * bump(t, 1.85, 0.58);
      p.l = ear * (48 + 23 * sin(16 * t)) + turn * 17;
      p.e = -12 * turn;
      p.sy += 0.06 * turn;
      p.h = bump(t, 1.33, 0.42);
      p.gy = -5 * turn;
      break;
    }
    case 'thinking':
      p.gx = 17 * sin(5 * t - 1.5);
      p.gy = -19;
      p.r = -10 + 3 * wave;
      p.l = 26 + 7 * wave;
      p.e = 7 + 4 * wave;
      p.sy = 0.97;
      break;
    case 'working': {
      // Read across a line, then glance back and nod.
      const line = (t % 0.92) / 0.92;
      const scan = Math.min(1, line / 0.8);
      p.gx = -21 + 42 * (scan - Math.max(0, line - 0.8) * 5);
      p.gy = 8 + 6 * scan;
      p.ey = 0.83;
      p.r = 5 * sin(6.83 * t - 2);
      p.sy = 0.98 - 0.06 * bump(line, 0.85, 0.17);
      p.l = 11 * sin(6.83 * t - 0.5);
      p.e = -p.l;
      break;
    }
    case 'success': {
      const up = Math.max(0, 1 - ((t - 0.64) / 0.34) ** 2);
      const squash = bump(t, 0.2, 0.18) + 0.7 * bump(t, 1.06, 0.16);
      p.y = -69 * up;
      p.r = 11 * up;
      p.h = Math.min(1, t * 4);
      p.sy = 1 - 0.18 * squash + 0.09 * up;
      p.sx = 1 + 0.13 * squash - 0.07 * up;
      p.l = 55 * bump(t, 0.83, 0.44) - 16 * bump(t, 0.41, 0.15) + 10 * bump(t, 1.32, 0.26);
      p.e = -p.l;
      break;
    }
    case 'alert': {
      const perk = bump(t, 0.5, 0.49);
      p.l = 15 + perk * (50 + 15 * sin(24 * t));
      p.e = -15 * bump(t, 0.9, 0.38);
      p.gx = -15 * perk;
      p.gy = -12 * perk;
      p.r = -9 * perk;
      p.ey += 0.31 * bump(t, 0.91, 0.58);
      p.sy += 0.07 * bump(t, 0.83, 0.49);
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
      break;
    }
  }
  return p;
}

// Full size: long ears that frame the face. Icon size: the same ears folded shorter, so the face fills the square.
const EARS = {
  full: [
    'M123 48 C85 38 60 65 32 102 C9 132 3 153 20 167 C39 183 64 167 79 141 L109 82Z',
    'M137 48 C175 38 200 65 228 102 C251 132 257 153 240 167 C221 183 196 167 181 141 L151 82Z',
  ],
  compact: [
    'M121 50 C90 40 66 60 48 92 C32 120 28 142 40 152 C54 162 72 150 84 128 L108 84Z',
    'M139 50 C170 40 194 60 212 92 C228 120 232 142 220 152 C206 162 188 150 176 128 L152 84Z',
  ],
};

/** Bigger at icon size, and without the small glint that would be less than a pixel. */
function Eye({ compact }: { compact: boolean }) {
  return compact ? (
    <>
      <ellipse rx="16" ry="24" className="mascot-ink" fill="#231f20" />
      <circle cx="-5" cy="-9" r="5.5" fill="#fff" />
    </>
  ) : (
    <>
      <ellipse rx="13.5" ry="21" className="mascot-ink" fill="#231f20" />
      <circle cx="-4.4" cy="-8" r="4.5" fill="#fff" />
      <circle cx="4.5" cy="6" r="1.7" fill="#fff" />
    </>
  );
}

/** One SVG, updated without a React render on every frame. */
export function LiveMascotStage({
  width,
  height,
  activity = 'idle',
}: {
  width: number;
  height: number;
  activity?: MascotActivity;
}) {
  const compact = height < COMPACT_MASCOT;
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
    const shadow = svg.querySelector('ellipse[data-part="shadow"]')!;
    const dots = part('dots'),
      stars = part('stars'),
      ring = part('ring');
    const lights = Array.from(dots.children);
    const drawCues = (t: number, still = false) => {
      dots.setAttribute('opacity', mood === 'thinking' ? '1' : '0');
      if (mood === 'thinking') {
        lights.forEach((light, i) =>
          light.setAttribute(
            'opacity',
            still ? '1' : String(0.2 + 0.8 * Math.max(0, Math.cos(t * 5 - i * 1.7)) ** 2),
          ),
        );
      }
      stars.setAttribute('opacity', String(mood === 'success' ? (still ? 1 : bump(t, 0.69, 0.43)) : 0));
      ring.setAttribute('opacity', String(mood === 'alert' ? (still ? 1 : bump(t, 0.55, 0.45)) : 0));
    };
    let px = 0,
      py = 0;
    let visible = true;
    const q = poseRef.current;
    const draw = (t: number, still = false) => {
      drawCues(t, still);
      shadow.setAttribute('rx', String(86 * Math.max(0.4, 1 + q.y / 160)));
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
      const t = Math.max(0, (now - changed) / 1000);
      const p = targetPose(mood, t, px, py, false);
      // A small mascot keeps its hop and ear wave inside the row it sits in.
      if (compact) p.y *= 0.3;
      p.ey *= 1 - 0.97 * bump(((now - blinkStart) / 1000) % 3.7, 2.35, 0.105);
      const k = 1 - Math.exp(-Math.max(0, Math.min(50, now - previous)) / 72);
      previous = now;
      keys.forEach((key) => (q[key] += (p[key] - q[key]) * k));
      draw(t);
      frame = requestAnimationFrame(animate);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      if (document.hidden || !visible) return;
      if (media.matches || (compact && rests(activityRef.current))) {
        mood = activityRef.current;
        Object.assign(q, targetPose(mood, 0, 0, 0, true));
        draw(0, true);
      } else {
        previous = performance.now();
        frame = requestAnimationFrame(animate);
      }
    };
    // A reduced-motion state change must update the pose without starting an animation; an icon-size
    // mascot also starts or stops its loop here when it wakes up or comes back to rest.
    const moodObserver = new MutationObserver(() => {
      if (media.matches || compact) sync();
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
        viewBox={compact ? '28 30 204 192' : '0 26 260 210'}
        focusable="false"
      >
        <ellipse data-part="shadow" cx="130" cy="223" rx="86" ry="6" fill="#000" opacity="0.13" />
        <g data-part="jump">
          <g data-part="body">
            <g className="mascot-body" fill="#ffc709">
              <g data-part="left-ear">
                <path d={compact ? EARS.compact[0] : EARS.full[0]} />
              </g>
              <g data-part="right-ear">
                <path d={compact ? EARS.compact[1] : EARS.full[1]} />
              </g>
              <path d="M130 43 C87 43 53 77 57 132 L58 153 C58 174 67 185 80 192 C83 215 114 219 123 196 L137 196 C146 219 177 215 180 192 C193 185 202 174 202 153 L203 132 C207 77 173 43 130 43Z" />
            </g>
            <g data-part="face">
              <g data-part="left-eye" transform="translate(102 119)">
                <Eye compact={compact} />
              </g>
              <g data-part="right-eye" transform="translate(158 119)">
                <Eye compact={compact} />
              </g>
              <g
                data-part="happy"
                opacity="0"
                stroke="#231f20"
                strokeWidth="8"
                fill="none"
                strokeLinecap="round"
              >
                <path d="M89 128 Q102 103 115 128 M145 128 Q158 103 171 128" />
              </g>
              <g
                data-part="closed"
                opacity="0"
                stroke="#231f20"
                strokeWidth="7"
                fill="none"
                strokeLinecap="round"
              >
                <path d="M90 119 Q102 136 114 119 M146 119 Q158 136 170 119" />
              </g>
            </g>
          </g>
        </g>
        <g className="mascot-cues" fill="currentColor">
          <g data-part="dots" opacity="0">
            <circle cx="98" cy="8" r="6" />
            <circle cx="130" cy="8" r="6" />
            <circle cx="162" cy="8" r="6" />
          </g>
          <g data-part="stars" opacity="0">
            <path d="M40 60q1-17 16-17-15-1-16-17-1 16-16 17 15 0 16 17M219 41q1-23 20-23-19-1-20-23-1 22-20 23 19 0 20 23" />
          </g>
          <g data-part="ring" opacity="0">
            <path
              d="M38 57 20 35 M58 44 54 17"
              fill="none"
              stroke="currentColor"
              strokeLinecap="round"
              strokeWidth="7"
            />
          </g>
        </g>
      </svg>
    </span>
  );
}
