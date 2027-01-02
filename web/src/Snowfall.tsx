import { useCallback, useEffect, useRef, useState } from 'react';
import {
  effectWanted,
  flakeCount,
  flakeRadius,
  hitsLedge,
  SEASON_KEYS,
  seasonOn,
  type Season,
} from './snow-season.ts';
import { CELL, flow, follow, land, makePile, settle, surfaceAt, sweep, type Pile } from './snow-pile.ts';

const CHANGE = 'step-season-change';

function savedChoice(season: Season | null): string | null {
  if (!season) return null;
  try {
    return localStorage.getItem(SEASON_KEYS[season]);
  } catch {
    return null;
  }
}

/** The season's decoration (if any), whether it is on, and a setter for Settings. All users see the same value. */
export function useSeasonEffect() {
  const read = () => {
    const season = seasonOn(new Date());
    return { season, on: effectWanted(season, savedChoice(season)) };
  };
  const [state, setState] = useState(read);
  useEffect(() => {
    const sync = () => setState(read());
    window.addEventListener(CHANGE, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(CHANGE, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  const setOn = useCallback((value: boolean) => {
    const season = seasonOn(new Date());
    if (!season) return;
    try {
      localStorage.setItem(SEASON_KEYS[season], value ? 'on' : 'off');
    } catch {
      /* Without storage the choice lasts until reload. */
    }
    setState({ season, on: value });
    window.dispatchEvent(new Event(CHANGE));
  }, []);
  return { ...state, setOn };
}

/** A clump of swept snow (or a drop of splashed water): a ball that flies off, then drops and is gone. */
type Clump = { x: number; y: number; vx: number; vy: number; r: number; life: number };
/** A ring where a drop met the water. */
type Ripple = { x: number; y: number; life: number };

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
  glow.addColorStop(0.45, core);
  glow.addColorStop(1, edge);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 32, 32);
  return sprite;
}

/** A water drop: rounded below, pointed above, with a small highlight. Drawn once and scaled. */
function dropSprite(colour: string) {
  const sprite = document.createElement('canvas');
  sprite.width = 16;
  sprite.height = 24;
  const ctx = sprite.getContext('2d');
  if (!ctx) return sprite;
  ctx.beginPath();
  ctx.moveTo(8, 1);
  ctx.bezierCurveTo(9.5, 7, 15, 11, 15, 16);
  ctx.arc(8, 16, 7, 0, Math.PI);
  ctx.bezierCurveTo(1, 11, 6.5, 7, 8, 1);
  ctx.fillStyle = colour;
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(5.5, 16.5, 1.6, 2.6, -0.3, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
  ctx.fill();
  return sprite;
}

type Zone = { left: number; top: number; width: number; bottom: number };

/** Snow falls only in the chat zone: the conversation column, under its title row. Elsewhere there is none. */
function chatZone(): Zone | null {
  const col = document.querySelector<HTMLElement>('.conversation-col');
  if (!col) return null;
  const rect = col.getBoundingClientRect();
  // In a task on a phone the title row floats in the app's bar, over the column's top edge.
  const bar =
    col.querySelector<HTMLElement>(':scope > .topbar') ??
    document.querySelector<HTMLElement>('.mobile-bar.in-task');
  const top = Math.max(rect.top, bar ? bar.getBoundingClientRect().bottom : rect.top);
  if (rect.width < 120 || rect.bottom - top < 120) return null;
  // On a phone the work pane lies over the whole chat: no snow on the page or file it shows.
  const pane = document.querySelector<HTMLElement>('.artifact-pane');
  if (pane) {
    const over = pane.getBoundingClientRect();
    if (Math.min(over.right, rect.right) - Math.max(over.left, rect.left) > rect.width / 2) return null;
  }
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

function tracePile(ctx: CanvasRenderingContext2D, pile: Pile, close: boolean, wave?: (x: number) => number) {
  const h = pile.heights;
  const y = (i: number) => {
    const x = pile.left + i * CELL;
    return pile.top - h[i] - (wave && h[i] > 0.5 ? wave(x) * Math.min(1, h[i] / 4) : 0);
  };
  ctx.beginPath();
  ctx.moveTo(pile.left, y(0));
  for (let i = 1; i < h.length - 1; i++) {
    const x = pile.left + i * CELL;
    ctx.quadraticCurveTo(x, y(i), x + CELL / 2, (y(i) + y(i + 1)) / 2);
  }
  ctx.lineTo(pile.left + (h.length - 1) * CELL, y(h.length - 1));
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

/** Songkran: a shallow, gently moving pool of water along the bottom of the chat. */
function drawWater(ctx: CanvasRenderingContext2D, pile: Pile, dark: boolean, t: number) {
  const wave = (x: number) => Math.sin(x * 0.045 + t * 2.2) * 1.2 + Math.sin(x * 0.11 - t * 1.4) * 0.6;
  tracePile(ctx, pile, true, wave);
  const deep = pile.top - Math.max(...pile.caps);
  const fill = ctx.createLinearGradient(0, deep, 0, pile.top);
  fill.addColorStop(0, dark ? 'rgba(110, 185, 245, 0.30)' : 'rgba(64, 160, 230, 0.22)');
  fill.addColorStop(1, dark ? 'rgba(70, 150, 230, 0.48)' : 'rgba(40, 140, 215, 0.38)');
  ctx.fillStyle = fill;
  ctx.fill();
  tracePile(ctx, pile, false, wave);
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = dark ? 'rgba(170, 220, 255, 0.9)' : 'rgba(40, 140, 215, 0.75)';
  ctx.stroke();
}

function drawRipple(ctx: CanvasRenderingContext2D, r: Ripple, dark: boolean) {
  const grow = 1 - r.life;
  ctx.beginPath();
  ctx.ellipse(r.x, r.y, 2 + grow * 12, 0.8 + grow * 3, 0, 0, Math.PI * 2);
  ctx.lineWidth = 1;
  ctx.strokeStyle = dark ? `rgba(190, 230, 255, ${r.life * 0.8})` : `rgba(40, 140, 215, ${r.life * 0.7})`;
  ctx.stroke();
}

function drawDrop(ctx: CanvasRenderingContext2D, c: Clump, dark: boolean) {
  ctx.beginPath();
  ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
  ctx.fillStyle = dark ? 'rgba(120, 195, 250, 0.85)' : 'rgba(50, 150, 225, 0.75)';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(c.x - c.r * 0.35, c.y - c.r * 0.35, Math.max(0.6, c.r * 0.3), 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.8)';
  ctx.fill();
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

function makeFlake(zone: Zone, anywhere: boolean, water: boolean): Flake {
  // Depth 0 = far (small, slow, faint), 1 = near.
  const depth = Math.random() ** 1.6;
  const active: Season = water ? 'songkran' : 'snow';
  return {
    x: zone.left + Math.random() * zone.width,
    y: anywhere ? zone.top + Math.random() * (zone.bottom - zone.top) : zone.top - 6,
    // Snow is fine and many, like Claude's own: 1.6–5 px dots. Water drops stay larger.
    r: flakeRadius(depth, active),
    // Water falls faster and straighter than snow, but stays calm enough to read under.
    speed: water ? 70 + depth * 110 : 14 + depth * 34,
    sway: water ? 1 + Math.random() * 3 : 6 + Math.random() * 18,
    phase: Math.random() * Math.PI * 2,
    // Fine flakes need a little more opacity to stay visible, most of all on the light theme.
    alpha: water ? 0.35 + depth * 0.5 : 0.55 + depth * 0.4,
  };
}

/** Quiet seasonal snow (or Songkran water) over the chat zone. Never takes clicks, stops under reduced motion and in a hidden tab. */
export function Snowfall() {
  const { on, season } = useSeasonEffect();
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
    const water = season === 'songkran';
    const darkDrop = dropSprite('rgba(140, 205, 255, 1)');
    const lightDrop = dropSprite('rgba(40, 140, 215, 1)');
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
      ripples: Ripple[] = [],
      carry = 0,
      pointer: { x: number; y: number } | null = null,
      swept: { x: number; y: number } | null = null,
      shelf: Pile | null = null,
      zone: Zone | null = null,
      splash: { left: number; top: number; width: number } | null = null;
    const findZone = () => {
      const next = chatZone();
      if (!next) {
        zone = null;
        flakes = [];
        ground = shelf = null;
        clumps = [];
        ripples = [];
        return;
      }
      const moved = !zone || Math.abs(zone.left - next.left) > 1 || Math.abs(zone.width - next.width) > 1;
      zone = next;
      const z = next;
      const want = flakeCount(z.width, z.bottom - z.top, season ?? 'snow');
      if (moved) flakes = [];
      // Opening a task on a phone puts the title row over the top of the zone: none may stay above it.
      flakes = flakes.filter((f) => f.y >= z.top - 8).slice(0, want);
      while (flakes.length < want) flakes.push(makeFlake(z, true, water));
      // On a phone the chat zone ends under the bottom bar, so a pile there sits on the bar's labels; like the Claude
      // app, a phone keeps just the pile on the message box.
      const phone = z.width < 600;
      ground = phone
        ? null
        : follow(ground, z.left, z.bottom, z.width, () =>
            water
              ? makePile(z.left, z.bottom, z.width, 16, 0.65, 3, true)
              : makePile(z.left, z.bottom, z.width, 22, 0.75, 3),
          );
      // Water does not settle on the message box; it splashes off it.
      const box = composerLedge(z);
      splash = water ? box : null;
      const ledge = water ? null : box;
      shelf = ledge
        ? follow(shelf, ledge.left, ledge.top, ledge.width, () =>
            makePile(ledge.left, ledge.top, ledge.width, width < 600 ? 14 : 16, 0.75, 7),
          )
        : null;
    };
    // Size the drawing to the canvas's real box, not to 100vh or innerHeight: on an iPhone the keyboard changes those
    // at different moments, which stretched the snow and left the piles floating mid-screen.
    let boxLeft = 0,
      boxTop = 0;
    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      width = rect.width || window.innerWidth;
      height = rect.height || window.innerHeight;
      boxLeft = rect.left;
      boxTop = rect.top;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      // Draw in page (client) coordinates, whatever the canvas's own offset.
      ctx.setTransform(ratio, 0, 0, ratio, -boxLeft * ratio, -boxTop * ratio);
      findZone();
    };
    const boxMoved = () => {
      const rect = canvas.getBoundingClientRect();
      return (
        Math.abs(rect.width - width) > 0.5 ||
        Math.abs(rect.height - height) > 0.5 ||
        Math.abs(rect.left - boxLeft) > 0.5 ||
        Math.abs(rect.top - boxTop) > 0.5
      );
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
      ctx.clearRect(boxLeft, boxTop, width, height);
      const t = now / 1000;
      if (now - ledgeAt > 500) {
        if (boxMoved()) resize();
        findZone();
        if (ground && !water) settle(ground);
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
      if (water && ground) flow(ground);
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
        if (splash && hitsLedge(f.r, 'songkran') && x > splash.left && x < splash.left + splash.width) {
          if (before < splash.top && f.y >= splash.top) {
            // A drop that hits the message box breaks into a couple of tiny drops.
            for (let n = 0; n < 2 && clumps.length < 40; n++)
              clumps.push({
                x,
                y: splash.top - 1,
                vx: (Math.random() - 0.5) * 120,
                vy: -60 - Math.random() * 60,
                r: 0.8 + Math.random() * 0.8,
                life: 0.7,
              });
            landed = true;
          }
        }
        if (shelf && hitsLedge(f.r, 'snow')) {
          const depth = surfaceAt(shelf, x);
          const surface = shelf.top - depth;
          if (depth >= 0 && before < surface && f.y >= surface) {
            land(shelf, x, f.r, 4.5);
            landed = true;
          }
        }
        if (!landed && ground) {
          const depth = surfaceAt(ground, x);
          if (depth >= 0 && f.y >= ground.top - depth) {
            land(ground, x, f.r, water ? 0.5 : 1.8);
            if (water && ripples.length < 30) ripples.push({ x, y: ground.top - depth, life: 1 });
            landed = true;
          }
        }
        if (landed || f.y - f.r > z.bottom) {
          flakes[i] = makeFlake(z, false, water);
          continue;
        }
        ctx.globalAlpha = f.alpha;
        if (water) {
          const w = 2.6 + f.r * 2;
          ctx.drawImage(dark ? darkDrop : lightDrop, x - w / 2, f.y - w * 1.5, w, w * 1.5);
        } else {
          const size = f.r * 3.2;
          ctx.drawImage(dark ? darkFlake : lightFlake, x - size / 2, f.y - size / 2, size, size);
        }
      }
      ctx.globalAlpha = 1;
      if (shelf) drawPile(ctx, shelf, dark);
      if (ground) {
        if (water) drawWater(ctx, ground, dark, t);
        else drawPile(ctx, ground, dark);
      }
      for (let i = ripples.length - 1; i >= 0; i--) {
        const r = ripples[i];
        r.life -= dt * 1.5;
        if (r.life <= 0) ripples.splice(i, 1);
        else drawRipple(ctx, r, dark);
      }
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
        if (water) drawDrop(ctx, c, dark);
        else drawClump(ctx, c, dark);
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
    // A finger lifts: stop sweeping (a mouse keeps hovering, so it keeps its place).
    const lift = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') leave();
    };
    // On a phone a drag soon turns into scrolling and the browser stops sending pointer moves; touch moves keep
    // coming, so a finger can sweep the snow while the page scrolls.
    const touch = (e: TouchEvent) => {
      const t = e.touches[0];
      if (t) pointer = { x: t.clientX, y: t.clientY };
    };
    // Swept snow gathers until there is enough for a ball, so one stroke throws a few round clumps.
    const kick = (x: number, amount: number, top: number, push: number) => {
      carry += amount;
      while (carry > 0 && clumps.length < 40) {
        const r = water
          ? 1.4 + Math.random() * 2
          : (width < 600 ? 2.2 : 2.8) + Math.random() * (width < 600 ? 2.4 : 3.4);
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
    const viewport = window.visualViewport;
    window.addEventListener('resize', resize);
    viewport?.addEventListener('resize', resize);
    viewport?.addEventListener('scroll', resize);
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('pointerdown', move, { passive: true });
    window.addEventListener('pointerup', lift, { passive: true });
    window.addEventListener('pointercancel', lift, { passive: true });
    window.addEventListener('touchstart', touch, { passive: true });
    window.addEventListener('touchmove', touch, { passive: true });
    window.addEventListener('touchend', leave, { passive: true });
    window.addEventListener('touchcancel', leave, { passive: true });
    document.documentElement.addEventListener('pointerleave', leave);
    window.addEventListener('blur', leave);
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', resize);
      viewport?.removeEventListener('resize', resize);
      viewport?.removeEventListener('scroll', resize);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerdown', move);
      window.removeEventListener('pointerup', lift);
      window.removeEventListener('pointercancel', lift);
      window.removeEventListener('touchstart', touch);
      window.removeEventListener('touchmove', touch);
      window.removeEventListener('touchend', leave);
      window.removeEventListener('touchcancel', leave);
      document.documentElement.removeEventListener('pointerleave', leave);
      window.removeEventListener('blur', leave);
      ctx.clearRect(boxLeft, boxTop, width, height);
    };
  }, [on, still, season]);

  if (!on || still) return null;
  return <canvas ref={canvasRef} className="snowfall" aria-hidden="true" />;
}
