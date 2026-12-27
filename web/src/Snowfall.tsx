import { useCallback, useEffect, useRef, useState } from 'react';
import { flakeCount, inSnowSeason, SNOW_KEY, snowWanted } from './snow-season.ts';
import { CELL, follow, land, makePile, settle, surfaceAt, sweep, type Pile } from './snow-pile.ts';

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

type Puff = { x: number; y: number; vx: number; vy: number; r: number; life: number };

const BRUSH = 22;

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

/** The message box, when one is on screen: snow settles on its top edge, inside its rounded corners. */
function composerLedge(height: number) {
  const box = document.querySelector<HTMLElement>('.composer');
  if (!box) return null;
  const rect = box.getBoundingClientRect();
  if (rect.width < 80 || rect.top < 40 || rect.top > height - 20) return null;
  const radius = parseFloat(getComputedStyle(box).borderTopLeftRadius) || 0;
  const inset = Math.min(rect.width / 4, radius * 0.7);
  return { left: rect.left + inset, top: rect.top + 0.5, width: rect.width - inset * 2 };
}

function tracePile(ctx: CanvasRenderingContext2D, pile: Pile, close: boolean) {
  const h = pile.heights;
  ctx.beginPath();
  ctx.moveTo(pile.left, pile.top - h[0]);
  for (let i = 1; i < h.length - 1; i++) {
    const x = pile.left + i * CELL;
    ctx.quadraticCurveTo(x, pile.top - h[i], x + CELL / 2, pile.top - (h[i] + h[i + 1]) / 2);
  }
  ctx.lineTo(pile.left + (h.length - 1) * CELL, pile.top - h[h.length - 1]);
  if (close) {
    ctx.lineTo(pile.left + (h.length - 1) * CELL, pile.top);
    ctx.lineTo(pile.left, pile.top);
    ctx.closePath();
  }
}

function drawPile(ctx: CanvasRenderingContext2D, pile: Pile, dark: boolean) {
  tracePile(ctx, pile, true);
  ctx.fillStyle = dark ? 'rgba(244, 247, 252, 0.94)' : 'rgb(255, 255, 255)';
  if (!dark) {
    ctx.shadowColor = 'rgba(110, 134, 172, 0.35)';
    ctx.shadowBlur = 6;
  }
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  // A cool rim on top, so white snow still reads on a white page.
  tracePile(ctx, pile, false);
  ctx.lineWidth = 1;
  ctx.strokeStyle = dark ? 'rgba(255, 255, 255, 0.9)' : 'rgba(150, 172, 206, 0.85)';
  ctx.stroke();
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
      themeAt = 0,
      ledgeAt = 0,
      ground: Pile | null = null,
      puffs: Puff[] = [],
      pointer: { x: number; y: number } | null = null,
      swept: { x: number; y: number } | null = null,
      shelf: Pile | null = null;
    const findShelf = () => {
      const ledge = composerLedge(height);
      shelf = ledge
        ? follow(shelf, ledge.left, ledge.top, ledge.width, () =>
            makePile(ledge.left, ledge.top, ledge.width, width < 600 ? 12 : 16, 0.75, 7),
          )
        : null;
    };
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
      ground = follow(ground, 0, height, width, () =>
        makePile(0, height, width, width < 600 ? 16 : 22, 0.75, 3),
      );
      findShelf();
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
      if (now - ledgeAt > 500) {
        findShelf();
        if (ground) settle(ground);
        if (shelf) settle(shelf);
        ledgeAt = now;
      }
      brush();
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        const before = f.y;
        f.y += f.speed * dt;
        if (pointer) {
          // Falling flakes drift out of the pointer's way.
          const dx = f.x - pointer.x,
            dy = f.y - pointer.y,
            near = Math.hypot(dx, dy);
          if (near < BRUSH * 1.6 && near > 0.1) f.x += (dx / near) * 90 * dt;
        }
        const x = f.x + Math.sin(t * 0.6 + f.phase) * f.sway;
        // Only near (bigger) flakes settle on the message box; far ones fall past it.
        let landed = false;
        if (shelf && f.r >= 1.6) {
          const depth = surfaceAt(shelf, x);
          const surface = shelf.top - depth;
          if (depth >= 0 && before < surface && f.y >= surface) {
            land(shelf, x, f.r, 2.5);
            landed = true;
          }
        }
        if (!landed && ground) {
          const depth = surfaceAt(ground, x);
          if (depth >= 0 && f.y >= ground.top - depth) {
            land(ground, x, f.r);
            landed = true;
          }
        }
        if (landed || f.y - f.r > height) {
          flakes[i] = makeFlake(width, height, false);
          continue;
        }
        const size = f.r * 4;
        ctx.globalAlpha = f.alpha;
        ctx.drawImage(dark ? darkFlake : lightFlake, x - size / 2, f.y - size / 2, size, size);
      }
      for (let i = puffs.length - 1; i >= 0; i--) {
        const p = puffs[i];
        p.vy += 260 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.life -= dt * 1.4;
        if (p.life <= 0 || p.y > height) {
          puffs.splice(i, 1);
          continue;
        }
        const size = p.r * 4;
        ctx.globalAlpha = Math.max(0, p.life) * 0.9;
        ctx.drawImage(dark ? darkFlake : lightFlake, p.x - size / 2, p.y - size / 2, size, size);
      }
      ctx.globalAlpha = 1;
      if (shelf) drawPile(ctx, shelf, dark);
      if (ground) drawPile(ctx, ground, dark);
    };
    // The pointer sweeps snow away. Listening only, never capturing, so every click still reaches the page.
    const move = (e: PointerEvent) => {
      pointer = { x: e.clientX, y: e.clientY };
    };
    const leave = () => {
      pointer = null;
      swept = null;
    };
    const kick = (x: number, amount: number, top: number) => {
      const count = Math.min(10, Math.round(amount / 6));
      for (let n = 0; n < count && puffs.length < 80; n++)
        puffs.push({
          x: x + (Math.random() - 0.5) * BRUSH,
          y: top - Math.random() * 6,
          vx: (Math.random() - 0.5) * 120,
          vy: -40 - Math.random() * 90,
          r: 0.8 + Math.random() * 1.6,
          life: 1,
        });
    };
    const brush = () => {
      if (!pointer) return;
      const from = swept ?? pointer;
      // Step along the path so a fast swipe clears a full stripe, not dots.
      const steps = Math.max(1, Math.ceil(Math.hypot(pointer.x - from.x, pointer.y - from.y) / (BRUSH / 2)));
      for (let n = 1; n <= steps; n++) {
        const x = from.x + ((pointer.x - from.x) * n) / steps;
        const y = from.y + ((pointer.y - from.y) * n) / steps;
        for (const pile of [shelf, ground]) {
          if (!pile) continue;
          const removed = sweep(pile, x, y, BRUSH);
          if (removed > 0) kick(x, removed, pile.top - surfaceAt(pile, x));
        }
      }
      swept = pointer;
    };
    resize();
    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('pointerdown', move, { passive: true });
    document.documentElement.addEventListener('pointerleave', leave);
    window.addEventListener('blur', leave);
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerdown', move);
      document.documentElement.removeEventListener('pointerleave', leave);
      window.removeEventListener('blur', leave);
      ctx.clearRect(0, 0, width, height);
    };
  }, [on, still]);

  if (!on || still) return null;
  return <canvas ref={canvasRef} className="snowfall" aria-hidden="true" />;
}
