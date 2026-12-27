import { useCallback, useEffect, useRef, useState } from 'react';
import { flakeCount, inSnowSeason, SNOW_KEY, snowWanted } from './snow-season.ts';

const CHANGE = 'step-snow-change';

function savedChoice(): string | null {
  try {
    return localStorage.getItem(SNOW_KEY);
  } catch {
    return null;
  }
}

/** Whether snow falls now, and a setter for Settings. Every user of the hook sees the same value. */
export function useSnow() {
  const [on, setOn] = useState(() => snowWanted(savedChoice(), new Date()));
  useEffect(() => {
    const sync = () => setOn(snowWanted(savedChoice(), new Date()));
    window.addEventListener(CHANGE, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(CHANGE, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  const setSnow = useCallback((value: boolean) => {
    try {
      localStorage.setItem(SNOW_KEY, value ? 'on' : 'off');
    } catch {
      /* Without storage the choice lasts until reload. */
    }
    setOn(value);
    window.dispatchEvent(new Event(CHANGE));
  }, []);
  return { on, setSnow, season: inSnowSeason(new Date()) };
}

type Flake = { x: number; y: number; r: number; speed: number; sway: number; phase: number; alpha: number };

function isDark() {
  const theme = document.documentElement.dataset.theme;
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
}

/** One soft round flake, drawn once and scaled: a bright core that fades out, like snow seen slightly out of focus. */
function flakeSprite(core: string, edge: string) {
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = 32;
  const ctx = sprite.getContext('2d');
  if (!ctx) return sprite;
  const glow = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  glow.addColorStop(0, core);
  glow.addColorStop(0.35, core);
  glow.addColorStop(1, edge);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 32, 32);
  return sprite;
}

function makeFlake(width: number, height: number, anywhere: boolean): Flake {
  // Depth 0 = far (small, slow, faint), 1 = near.
  const depth = Math.random() ** 1.6;
  return {
    x: Math.random() * width,
    y: anywhere ? Math.random() * height : -6,
    r: 0.8 + depth * 2.4,
    speed: 14 + depth * 34,
    sway: 6 + Math.random() * 18,
    phase: Math.random() * Math.PI * 2,
    alpha: 0.35 + depth * 0.5,
  };
}

/** Quiet falling snow over the page. Never takes clicks, stops under reduced motion and in a hidden tab. */
export function Snowfall() {
  const { on } = useSnow();
  const [still, setStill] = useState(() =>
    Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches),
  );
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!query?.addEventListener) return;
    const change = () => setStill(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!on || still || !canvas || !ctx) return;
    // On a white page a white flake vanishes, so light mode uses a cool blue-grey.
    const darkFlake = flakeSprite('rgba(255, 255, 255, 1)', 'rgba(255, 255, 255, 0)');
    const lightFlake = flakeSprite('rgba(150, 172, 206, 1)', 'rgba(150, 172, 206, 0)');
    let width = 0,
      height = 0,
      flakes: Flake[] = [],
      frame = 0,
      last = 0,
      dark = false,
      themeAt = 0;
    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      const want = flakeCount(width, height);
      flakes = flakes.slice(0, want);
      while (flakes.length < want) flakes.push(makeFlake(width, height, true));
    };
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      if (document.hidden) {
        last = now;
        return;
      }
      // Cap the step so a tab that wakes up does not jump every flake at once.
      const dt = Math.min(0.05, last ? (now - last) / 1000 : 0);
      last = now;
      if (now - themeAt > 1000) {
        dark = isDark();
        themeAt = now;
      }
      ctx.clearRect(0, 0, width, height);
      const t = now / 1000;
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        f.y += f.speed * dt;
        const x = f.x + Math.sin(t * 0.6 + f.phase) * f.sway;
        if (f.y - f.r > height) {
          flakes[i] = makeFlake(width, height, false);
          continue;
        }
        const size = f.r * 4;
        ctx.globalAlpha = f.alpha;
        ctx.drawImage(dark ? darkFlake : lightFlake, x - size / 2, f.y - size / 2, size, size);
      }
      ctx.globalAlpha = 1;
    };
    resize();
    window.addEventListener('resize', resize);
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', resize);
      ctx.clearRect(0, 0, width, height);
    };
  }, [on, still]);

  if (!on || still) return null;
  return <canvas ref={canvasRef} className="snowfall" aria-hidden="true" />;
}
