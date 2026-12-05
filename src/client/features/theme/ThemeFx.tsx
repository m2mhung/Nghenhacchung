import React, { useEffect, useRef } from 'react';
import { getThemePreset, type ThemeFxKind } from './themes';
import { useTheme } from './useTheme';

/**
 * Cursor/touch-reactive background for the "interactive" themes. A single 2D canvas behind
 * the content (no WebGL, no libraries). With no pointer around (phones at rest) a virtual
 * one drifts slowly so the page still feels alive, at half frame rate to spare the battery.
 * With "reduce motion" on (Windows: animation effects off) nothing moves by itself: the
 * effect only answers the user's own pointer, then comes to rest.
 */
export function ThemeFx() {
  const { themeId, resolvedMode } = useTheme();
  const fx = getThemePreset(themeId).fx;
  if (!fx) return null;
  return <FxCanvas key={`${fx}-${resolvedMode}`} fx={fx} dark={resolvedMode === 'dark'} />;
}

const IDLE_AFTER_MS = 2500;
/** Reduced motion: how long after the last input the trails get to fade before stopping. */
const SETTLE_MS = 2000;

function FxCanvas({ fx, dark }: { fx: ThemeFxKind; dark: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      return;
    }
    if (!ctx) return;

    // The theme's own palette, so each effect matches buttons and chips.
    const css = getComputedStyle(document.documentElement);
    const shade = dark ? 500 : 400;
    const colors = ['primary', 'secondary', 'highlight'].map(
      (role) => css.getPropertyValue(`--nnc-${role}-${shade}`).trim() || '#8b5cf6'
    );
    const scene = createScene(fx, ctx, colors, dark);

    const pointer = { x: window.innerWidth / 2, y: window.innerHeight / 3, vx: 0, vy: 0, lastInput: -Infinity };
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
      scene.resize(w, h);
    };
    const move = (x: number, y: number) => {
      pointer.vx = x - pointer.x;
      pointer.vy = y - pointer.y;
      pointer.x = x;
      pointer.y = y;
      pointer.lastInput = performance.now();
    };
    const onPointer = (e: PointerEvent) => move(e.clientX, e.clientY);
    // Scrolling cancels pointer events on phones; touchmove keeps reporting the finger.
    const onTouch = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (touch) move(touch.clientX, touch.clientY);
    };
    const onDown = (e: PointerEvent) => {
      move(e.clientX, e.clientY);
      scene.press(e.clientX, e.clientY);
    };

    resize();
    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', onPointer, { passive: true });
    window.addEventListener('pointerdown', onDown, { passive: true });
    window.addEventListener('touchmove', onTouch, { passive: true });

    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    let raf = 0;
    let frame = 0;
    const tick = (now: number) => {
      raf = window.requestAnimationFrame(tick);
      frame += 1;
      if (still && now - pointer.lastInput > SETTLE_MS) return;
      const idle = !still && now - pointer.lastInput > IDLE_AFTER_MS;
      if (idle && frame % 2 === 1) return;
      if (idle) {
        const w = window.innerWidth;
        const h = window.innerHeight;
        const x = w * (0.5 + 0.38 * Math.sin(now / 4100));
        const y = h * (0.45 + 0.34 * Math.sin(now / 2900 + 1.3));
        const ease = 0.04;
        pointer.vx = (x - pointer.x) * ease;
        pointer.vy = (y - pointer.y) * ease;
        pointer.x += pointer.vx;
        pointer.y += pointer.vy;
      }
      scene.draw(pointer, now);
      pointer.vx *= 0.8;
      pointer.vy *= 0.8;
    };
    if (still) scene.draw(pointer, 0);
    raf = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('touchmove', onTouch);
    };
  }, [fx, dark]);

  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      data-testid="theme-fx"
      data-fx={fx}
      className="pointer-events-none fixed inset-0 -z-10 h-full w-full"
    />
  );
}

interface Pointer {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

interface Scene {
  resize(w: number, h: number): void;
  draw(p: Pointer, now: number): void;
  press(x: number, y: number): void;
}

/** Soft round glow in any CSS colour (including oklch), drawn once and reused. */
function glowSprite(color: string): HTMLCanvasElement {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  g.fillStyle = color;
  g.fillRect(0, 0, size, size);
  g.globalCompositeOperation = 'destination-in';
  const fade = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  fade.addColorStop(0, 'rgba(0,0,0,1)');
  fade.addColorStop(0.4, 'rgba(0,0,0,0.55)');
  fade.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = fade;
  g.fillRect(0, 0, size, size);
  return c;
}

function createScene(
  fx: ThemeFxKind,
  ctx: CanvasRenderingContext2D,
  colors: string[],
  dark: boolean
): Scene {
  let w = 0;
  let h = 0;
  const blend: GlobalCompositeOperation = dark ? 'lighter' : 'source-over';
  const glows = colors.map(glowSprite);
  const glow = (i: number, x: number, y: number, rx: number, ry: number, alpha: number) => {
    ctx.globalAlpha = alpha;
    ctx.drawImage(glows[i % glows.length]!, x - rx, y - ry, rx * 2, ry * 2);
  };
  const clear = () => {
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = blend;
  };
  const size = (nw: number, nh: number) => {
    w = nw;
    h = nh;
  };

  if (fx === 'aurora') {
    // Curtains of light that lean towards the pointer, each with its own lag.
    const bands = Array.from({ length: 9 }, (_, i) => ({ x: 0, y: 0, lag: 0.008 + i * 0.004, phase: i * 0.7 }));
    return {
      resize(nw, nh) {
        size(nw, nh);
        bands.forEach((band, i) => {
          if (band.x === 0 && band.y === 0) {
            band.x = (nw * (i + 0.5)) / bands.length;
            band.y = nh * 0.35;
          }
        });
      },
      press() {},
      draw(p, now) {
        clear();
        bands.forEach((b, i) => {
          const homeX = (w * (i + 0.5)) / bands.length;
          const tx = homeX + (p.x - homeX) * 0.45 + Math.sin(now / 1900 + b.phase) * 60;
          const ty = p.y * 0.6 + h * 0.12 + Math.cos(now / 2300 + b.phase) * 50;
          b.x += (tx - b.x) * b.lag * 3;
          b.y += (ty - b.y) * b.lag * 3;
          glow(i, b.x, b.y, 90 + (i % 3) * 30, Math.max(220, h * 0.42), dark ? 0.34 : 0.3);
        });
      },
    };
  }

  if (fx === 'smoke') {
    // Puffs dropped along the pointer path; faster strokes throw bigger, faster smoke.
    const puffs: { x: number; y: number; vx: number; vy: number; r: number; life: number; c: number }[] = [];
    let hue = 0;
    const emit = (x: number, y: number, vx: number, vy: number, r: number) => {
      puffs.push({ x, y, vx, vy, r, life: 1, c: Math.floor(hue) });
      if (puffs.length > 140) puffs.shift();
    };
    return {
      resize: size,
      press(x, y) {
        for (let i = 0; i < 14; i += 1) {
          const a = (i / 14) * Math.PI * 2;
          emit(x, y, Math.cos(a) * 3, Math.sin(a) * 3, 34);
        }
      },
      draw(p) {
        clear();
        const speed = Math.min(40, Math.hypot(p.vx, p.vy));
        hue = (hue + 0.03) % colors.length;
        if (speed > 0.4) {
          emit(p.x, p.y, p.vx * 0.12 + (Math.random() - 0.5), p.vy * 0.12 + (Math.random() - 0.5), 28 + speed * 1.6);
        }
        for (let i = puffs.length - 1; i >= 0; i -= 1) {
          const s = puffs[i]!;
          s.life -= 0.012;
          if (s.life <= 0) {
            puffs.splice(i, 1);
            continue;
          }
          s.x += s.vx;
          s.y += s.vy;
          s.vx *= 0.96;
          s.vy = s.vy * 0.96 - 0.03;
          s.r += 0.9;
          glow(s.c, s.x, s.y, s.r, s.r, s.life * (dark ? 0.42 : 0.4));
        }
      },
    };
  }

  if (fx === 'water') {
    const rings: { x: number; y: number; r: number; life: number; c: number; strength: number }[] = [];
    let last = { x: -999, y: -999 };
    let lastDrop = 0;
    let n = 0;
    const drop = (x: number, y: number, strength: number) => {
      rings.push({ x, y, r: 4, life: 1, c: n++ % colors.length, strength });
      if (rings.length > 60) rings.shift();
    };
    return {
      resize: size,
      press(x, y) {
        drop(x, y, 2.2);
        drop(x, y, 1.2);
      },
      draw(p, now) {
        clear();
        if (Math.hypot(p.x - last.x, p.y - last.y) > 34) {
          drop(p.x, p.y, 1);
          last = { x: p.x, y: p.y };
        }
        if (now - lastDrop > 900) {
          drop(Math.random() * w, Math.random() * h, 0.7);
          lastDrop = now;
        }
        glow(0, p.x, p.y, 150, 150, dark ? 0.18 : 0.2);
        for (let i = rings.length - 1; i >= 0; i -= 1) {
          const r = rings[i]!;
          r.life -= 0.011;
          if (r.life <= 0) {
            rings.splice(i, 1);
            continue;
          }
          r.r += 1.4 * r.strength;
          ctx.strokeStyle = colors[r.c]!;
          ctx.lineWidth = 1.5 + r.life * 3;
          for (const [scale, alpha] of [[1, 0.95], [0.66, 0.6]] as const) {
            ctx.globalAlpha = r.life * alpha;
            ctx.beginPath();
            ctx.ellipse(r.x, r.y, r.r * scale, r.r * scale * 0.62, 0, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
      },
    };
  }

  if (fx === 'stars') {
    let stars: { x: number; y: number; vx: number; vy: number; r: number; c: number }[] = [];
    return {
      resize(nw, nh) {
        // Phone URL bars change only the height: keep the same sky then.
        const sameWidth = nw === w && stars.length > 0;
        size(nw, nh);
        if (sameWidth) return;
        const count = Math.max(40, Math.min(130, Math.round((nw * nh) / 11000)));
        stars = Array.from({ length: count }, (_, i) => ({
          x: Math.random() * nw,
          y: Math.random() * nh,
          vx: (Math.random() - 0.5) * 0.35,
          vy: (Math.random() - 0.5) * 0.35,
          r: 1.2 + Math.random() * 2.2,
          c: i % 3,
        }));
      },
      press(x, y) {
        for (const s of stars) {
          const dx = s.x - x;
          const dy = s.y - y;
          const d = Math.hypot(dx, dy) || 1;
          if (d < 220) {
            s.vx += (dx / d) * (1 - d / 220) * 7;
            s.vy += (dy / d) * (1 - d / 220) * 7;
          }
        }
      },
      draw(p) {
        clear();
        const near: typeof stars = [];
        for (const s of stars) {
          const dx = s.x - p.x;
          const dy = s.y - p.y;
          const d = Math.hypot(dx, dy) || 1;
          if (d < 90) {
            s.vx += (dx / d) * 0.12;
            s.vy += (dy / d) * 0.12;
          }
          if (d < 190) near.push(s);
          s.x = (s.x + s.vx + w) % w;
          s.y = (s.y + s.vy + h) % h;
          // settle back to a gentle drift after being pushed
          if (Math.hypot(s.vx, s.vy) > 0.4) {
            s.vx *= 0.96;
            s.vy *= 0.96;
          }
          ctx.globalAlpha = d < 190 ? 1 : 0.8;
          ctx.fillStyle = colors[s.c]!;
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.strokeStyle = colors[0]!;
        ctx.lineWidth = 1;
        for (let i = 0; i < near.length; i += 1) {
          const a = near[i]!;
          ctx.globalAlpha = Math.max(0, 1 - Math.hypot(a.x - p.x, a.y - p.y) / 190) * 0.85;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(a.x, a.y);
          ctx.stroke();
          for (let j = i + 1; j < near.length; j += 1) {
            const b = near[j]!;
            const d = Math.hypot(a.x - b.x, a.y - b.y);
            if (d > 100) continue;
            ctx.globalAlpha = (1 - d / 100) * 0.7;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
      },
    };
  }

  // stage: a follow-spot over a dot grid; dots swell and are pulled towards the light.
  const light = { x: 0, y: 0 };
  let flash = 0;
  const GAP = 34;
  return {
    resize: size,
    press() {
      flash = 1;
    },
    draw(p, now) {
      clear();
      light.x += (p.x - light.x) * 0.14;
      light.y += (p.y - light.y) * 0.14;
      flash *= 0.93;
      const reach = 230 + flash * 160;
      glow(0, light.x, light.y, reach * 1.25, reach * 1.25, dark ? 0.55 : 0.4);
      glow(2, light.x, light.y, reach * 0.45, reach * 0.45, dark ? 0.3 : 0.24);
      glow(1, w * (0.5 + 0.45 * Math.sin(now / 3700)), 0, 200, h * 0.55, 0.12);
      ctx.fillStyle = colors[2]!;
      for (let y = GAP / 2; y < h; y += GAP) {
        for (let x = GAP / 2; x < w; x += GAP) {
          const dx = light.x - x;
          const dy = light.y - y;
          const d = Math.hypot(dx, dy);
          const near = Math.max(0, 1 - d / reach);
          ctx.globalAlpha = 0.22 + near * 0.75;
          ctx.beginPath();
          ctx.arc(x + dx * near * 0.12, y + dy * near * 0.12, 1 + near * 2.6, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    },
  };
}
