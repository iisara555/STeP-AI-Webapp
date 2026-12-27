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

/** A clump of swept snow: a round ball that flies off the pointer, then drops and is gone. */
type Clump = { x: number; y: number; vx: number; vy: number; r: number; life: number };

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

type Zone = { left: number; top: number; width: number; bottom: number };

/** Snow falls only in the chat zone: the conversation column, under its title row. Elsewhere there is none. */
function chatZone(): Zone | null {
  const col = document.querySelector<HTMLElement>('.conversation-col');
  if (!col) return null;
  const rect = col.getBoundingClientRect();
  const bar = col.querySelector<HTMLElement>(':scope > .topbar');
  const top = Math.max(rect.top, bar ? bar.getBoundingClientRect().bottom : rect.top);
  if (rect.width < 120 || rect.bottom - top < 120) return null;
  return { left: rect.left, top, width: rect.width, bottom: rect.bottom };
}

/** The message box, when one is in the zone: snow settles on its top edge, inside its rounded corners. */
function composerLedge(zone: Zone) {
  const box = document.querySelector<HTMLElement>('.conversation-col .composer');
  if (!box) return null;
  const rect = box.getBoundingClientRect();
  if (rect.width < 80 || rect.top < zone.top + 30 || rect.top > zone.bottom - 20) return null;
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

function drawClump(ctx: CanvasRenderingContext2D, c: Clump, dark: boolean) {
  ctx.beginPath();
  ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
  ctx.fillStyle = dark ? 'rgb(244, 247, 252)' : 'rgb(255, 255, 255)';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = dark ? 'rgba(200, 212, 230, 0.9)' : 'rgba(150, 172, 206, 0.9)';
  ctx.stroke();
}

function makeFlake(zone: Zone, anywhere: boolean): Flake {
  // Depth 0 = far (small, slow, faint), 1 = near.
  const depth = Math.random() ** 1.6;
  return {
    x: zone.left + Math.random() * zone.width,
    y: anywhere ? zone.top + Math.random() * (zone.bottom - zone.top) : zone.top - 6,
    r: 0.8 + depth * 2.4,
    speed: 14 + depth * 34,
    sway: 6 + Math.random() * 18,
    phase: Math.random() * Math.PI * 2,
    alpha: 0.35 + depth * 0.5,
  };
}

/** Quiet falling snow over the chat zone. Never takes clicks, stops under reduced motion and in a hidden tab. */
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
      clumps: Clump[] = [],
      carry = 0,
      pointer: { x: number; y: number } | null = null,
      swept: { x: number; y: number } | null = null,
      shelf: Pile | null = null,
      zone: Zone | null = null;
    const findZone = () => {
      const next = chatZone();
      if (!next) {
        zone = null;
        flakes = [];
        ground = shelf = null;
        clumps = [];
        return;
      }
      const moved = !zone || Math.abs(zone.left - next.left) > 1 || Math.abs(zone.width - next.width) > 1;
      zone = next;
      const z = next;
      const want = flakeCount(z.width, z.bottom - z.top);
      if (moved) flakes = [];
      flakes = flakes.slice(0, want);
      while (flakes.length < want) flakes.push(makeFlake(z, true));
      ground = follow(ground, z.left, z.bottom, z.width, () =>
        makePile(z.left, z.bottom, z.width, width < 600 ? 16 : 22, 0.75, 3),
      );
      const ledge = composerLedge(z);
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
      findZone();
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
        findZone();
        if (ground) settle(ground);
        if (shelf) settle(shelf);
        ledgeAt = now;
      }
      if (!zone) return;
      const z = zone;
      ctx.save();
      ctx.beginPath();
      ctx.rect(z.left, z.top, z.width, z.bottom - z.top);
      ctx.clip();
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
        if (landed || f.y - f.r > z.bottom) {
          flakes[i] = makeFlake(z, false);
          continue;
        }
        const size = f.r * 4;
        ctx.globalAlpha = f.alpha;
        ctx.drawImage(dark ? darkFlake : lightFlake, x - size / 2, f.y - size / 2, size, size);
      }
      ctx.globalAlpha = 1;
      if (shelf) drawPile(ctx, shelf, dark);
      if (ground) drawPile(ctx, ground, dark);
      for (let i = clumps.length - 1; i >= 0; i--) {
        const c = clumps[i];
        c.vy += 520 * dt;
        c.x += c.vx * dt;
        c.y += c.vy * dt;
        c.life -= dt * 0.8;
        if (c.life <= 0 || c.y - c.r > z.bottom) {
          clumps.splice(i, 1);
          continue;
        }
        ctx.globalAlpha = Math.min(1, c.life * 2.5);
        drawClump(ctx, c, dark);
      }
      ctx.globalAlpha = 1;
      ctx.restore();
    };
    // The pointer sweeps snow away. Listening only, never capturing, so every click still reaches the page.
    const move = (e: PointerEvent) => {
      pointer = { x: e.clientX, y: e.clientY };
    };
    const leave = () => {
      pointer = null;
      swept = null;
    };
    // Swept snow gathers until there is enough for a ball, so one stroke throws a few round clumps.
    const kick = (x: number, amount: number, top: number, push: number) => {
      carry += amount;
      while (carry > 0 && clumps.length < 40) {
        const r = (width < 600 ? 2.2 : 2.8) + Math.random() * (width < 600 ? 2.4 : 3.4);
        if (carry < r * r * 1.4) break;
        carry -= r * r * 1.4;
        clumps.push({
          x: x + (Math.random() - 0.5) * BRUSH * 0.6,
          y: top - r,
          vx: Math.max(-170, Math.min(170, push * 6)) + (Math.random() - 0.5) * 60,
          vy: -50 - Math.random() * 70,
          r,
          life: 1,
        });
      }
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
          if (removed > 0) kick(x, removed, pile.top - surfaceAt(pile, x), (pointer.x - from.x) / steps);
        }
      }
      swept = pointer;
      if (carry > 0) carry *= 0.9;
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
