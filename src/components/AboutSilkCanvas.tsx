import React, { useEffect, useRef } from 'react';

/**
 * The About card's silk field: threads that drift through a sine-based
 * direction field and part around the pointer.
 *
 * Each thread is a moving head with a fading trail (a short position history),
 * not a static curve re-evaluated in place — static curves look like tangled
 * wire once several cross. Only the head is integrated; the trail is drawn as
 * one polyline with a gradient from transparent tail to bright head.
 *
 * Mounted only while the About tab is open (the tab is conditionally rendered),
 * so the animation loop stops when the tab collapses or the modal closes.
 *
 * Theme handling: the palette is a curated blue → periwinkle/lavender → rose
 * silk set. Light mode uses the mapped `--accent` as its lead blue and deeper
 * hues with normal compositing; dark mode uses pastel tints and additive
 * blending, so the threads glow instead of reading as saturated blue.
 */

interface TrailPoint {
  x: number;
  y: number;
}

interface Thread {
  x: number;
  y: number;
  hue: number;
  width: number;
  speed: number;
  trailLength: number;
  phase: number;
  age: number;
  outside: number;
  history: TrailPoint[];
}

interface PaletteEntry {
  r: number;
  g: number;
  b: number;
  alpha: number;
}

/** Blue leads; rose is the rare warm highlight. */
const HUE_WEIGHTS = [0, 0, 0, 0, 1, 1, 1, 2, 2, 3] as const;

const AboutSilkCanvas: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const host = canvas?.parentElement;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!host || !ctx) return;

    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const isLight = () => document.documentElement.getAttribute('data-theme') === 'light';

    const state = {
      width: 0,
      height: 0,
      dpr: 1,
      time: 0,
      threads: [] as Thread[],
      palette: [] as PaletteEntry[],
      pointer: { x: 0, y: 0, active: false },
      raf: 0,
      lastFrame: 0,
    };

    const readAccent = (): [number, number, number] => {
      const raw = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
      const [r, g, b] = raw.split(/\s+/).map(Number);
      return [
        Number.isFinite(r) ? r : 59,
        Number.isFinite(g) ? g : 130,
        Number.isFinite(b) ? b : 246,
      ];
    };

    const buildPalette = () => {
      const [ar, ag, ab] = readAccent();
      state.palette = isLight()
        ? [
            { r: ar, g: ag, b: ab, alpha: 0.34 },
            { r: 79, g: 70, b: 229, alpha: 0.23 },
            { r: 124, g: 58, b: 237, alpha: 0.2 },
            { r: 219, g: 39, b: 119, alpha: 0.12 },
          ]
        : [
            { r: ar, g: ag, b: ab, alpha: 0.42 },
            { r: 165, g: 180, b: 252, alpha: 0.34 },
            { r: 196, g: 181, b: 253, alpha: 0.3 },
            { r: 249, g: 168, b: 212, alpha: 0.18 },
          ];
    };

    const angleAt = (x: number, y: number, t: number, phase: number) => {
      const nx = x / state.width;
      const ny = y / state.height;
      return (
        0.25
        + Math.sin(nx * 2.6 + t * 0.14 + phase * 0.25) * 0.5
        + Math.cos(ny * 3.2 - t * 0.1 + phase * 0.4) * 0.4
        + Math.sin((nx + ny) * 1.7 + t * 0.08) * 0.2
      );
    };

    const createThread = (initial = false): Thread => {
      const trailLength = 46 + Math.floor(Math.random() * 30);
      const speed = 1.8 + Math.random() * 1.2;
      const phase = Math.random() * Math.PI * 2;
      // Seed the trail by walking backwards along the field from the head, so
      // the card is full of silk on the very first frame.
      let x = Math.random() * state.width;
      let y = Math.random() * state.height;
      const history: TrailPoint[] = [];
      for (let i = 0; i < trailLength; i += 1) {
        history.push({ x, y });
        const angle = angleAt(x, y, state.time, phase);
        x -= Math.cos(angle) * speed;
        y -= Math.sin(angle) * speed;
      }
      history.reverse();

      const hue = HUE_WEIGHTS[Math.floor(Math.random() * HUE_WEIGHTS.length)];
      return {
        x: history[history.length - 1]?.x ?? 0,
        y: history[history.length - 1]?.y ?? 0,
        hue,
        width: 0.8 + Math.random() * 1.2,
        speed,
        trailLength,
        phase,
        // Seeded threads are already at full opacity; respawned ones fade in.
        age: initial ? 1.2 + Math.random() * 2 : 0,
        outside: 0,
        history,
      };
    };

    const stepThread = (thread: Thread, dt: number, t: number) => {
      let angle = angleAt(thread.x, thread.y, t, thread.phase);

      if (state.pointer.active) {
        const dx = thread.x - state.pointer.x;
        const dy = thread.y - state.pointer.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const radius = 170;
        if (dist < radius && dist > 0.01) {
          // Bend the direction away from the pointer, strongest at its centre.
          // This is what makes the silk part around the cursor.
          const push = (1 - dist / radius) ** 2 * 3.6;
          const vx = Math.cos(angle) + (dx / dist) * push;
          const vy = Math.sin(angle) + (dy / dist) * push;
          angle = Math.atan2(vy, vx);
        }
      }

      thread.x += Math.cos(angle) * thread.speed;
      thread.y += Math.sin(angle) * thread.speed;
      thread.age += dt;

      thread.history.push({ x: thread.x, y: thread.y });
      if (thread.history.length > thread.trailLength) thread.history.shift();

      const margin = 24;
      if (
        thread.x < -margin || thread.x > state.width + margin
        || thread.y < -margin || thread.y > state.height + margin
      ) {
        thread.outside += dt;
      } else {
        thread.outside = 0;
      }
    };

    const drawThread = (thread: Thread, t: number) => {
      const entry = state.palette[thread.hue % state.palette.length];
      if (!entry || thread.history.length < 2) return;

      const fadeIn = Math.min(1, thread.age / 1.2);
      const fadeOut = Math.max(0, 1 - thread.outside / 1.2);
      const shimmer = 0.85 + Math.sin(t * 0.9 + thread.phase) * 0.15;
      const alpha = entry.alpha * fadeIn * fadeOut * shimmer;
      if (alpha <= 0.002) return;

      const head = thread.history[thread.history.length - 1];
      const tail = thread.history[0];
      const gradient = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
      gradient.addColorStop(0, `rgba(${entry.r}, ${entry.g}, ${entry.b}, 0)`);
      gradient.addColorStop(0.4, `rgba(${entry.r}, ${entry.g}, ${entry.b}, ${alpha * 0.65})`);
      gradient.addColorStop(1, `rgba(${entry.r}, ${entry.g}, ${entry.b}, ${alpha})`);

      ctx.beginPath();
      ctx.moveTo(tail.x, tail.y);
      for (let i = 1; i < thread.history.length; i += 1) {
        ctx.lineTo(thread.history[i].x, thread.history[i].y);
      }
      ctx.strokeStyle = gradient;

      // Wide, faint halo first, then the crisp core — same path, two strokes.
      ctx.lineWidth = thread.width * 6;
      ctx.globalAlpha = 0.3;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.lineWidth = thread.width;
      ctx.stroke();

      // A small glowing head gives the thread a direction and a sparkle.
      ctx.beginPath();
      ctx.arc(head.x, head.y, thread.width * 1.7, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${entry.r}, ${entry.g}, ${entry.b}, ${Math.min(1, alpha * 1.6)})`;
      ctx.fill();
    };

    const drawFrame = (t: number) => {
      ctx.clearRect(0, 0, state.width, state.height);
      ctx.globalCompositeOperation = isLight() ? 'source-over' : 'lighter';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const thread of state.threads) drawThread(thread, t);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    };

    const resize = () => {
      const rect = host.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      state.width = rect.width;
      state.height = rect.height;
      state.dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(rect.width * state.dpr);
      canvas.height = Math.round(rect.height * state.dpr);
      ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);

      const count = Math.round(Math.min(104, Math.max(44, rect.width / 6.5)));
      state.threads = Array.from({ length: count }, () => createThread(true));
      drawFrame(state.time);
    };

    const loop = (now: number) => {
      if (!state.lastFrame) state.lastFrame = now;
      const dt = Math.min(0.05, (now - state.lastFrame) / 1000);
      state.lastFrame = now;
      state.time += dt;

      for (const thread of state.threads) {
        stepThread(thread, dt, state.time);
        if (thread.outside > 1.2) {
          // The whole trail is off-card by now, so replacing it is invisible.
          Object.assign(thread, createThread());
        }
      }
      drawFrame(state.time);

      state.raf = requestAnimationFrame(loop);
    };

    const stop = () => {
      if (state.raf) cancelAnimationFrame(state.raf);
      state.raf = 0;
      state.lastFrame = 0;
    };

    const start = () => {
      if (state.raf || motionQuery.matches || document.hidden) return;
      state.lastFrame = 0;
      state.raf = requestAnimationFrame(loop);
    };

    const syncMotion = () => {
      stop();
      if (motionQuery.matches) {
        // Reduced motion: one still frame is still prettier than an empty card.
        drawFrame(state.time);
      } else {
        start();
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      const rect = host.getBoundingClientRect();
      state.pointer.x = event.clientX - rect.left;
      state.pointer.y = event.clientY - rect.top;
      state.pointer.active = true;
    };
    const onPointerEnd = () => {
      state.pointer.active = false;
    };
    const onVisibility = () => {
      if (document.hidden) stop();
      else syncMotion();
    };
    const onThemeChange = () => {
      buildPalette();
      if (motionQuery.matches) drawFrame(state.time);
    };

    const resizeObserver = new ResizeObserver(() => {
      resize();
      if (motionQuery.matches) drawFrame(state.time);
    });
    const themeObserver = new MutationObserver(onThemeChange);

    buildPalette();
    resize();
    syncMotion();

    resizeObserver.observe(host);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    motionQuery.addEventListener('change', syncMotion);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('resize', resize);
    host.addEventListener('pointermove', onPointerMove, { passive: true });
    host.addEventListener('pointerleave', onPointerEnd);
    host.addEventListener('pointerup', onPointerEnd, { passive: true });
    host.addEventListener('pointercancel', onPointerEnd, { passive: true });

    return () => {
      stop();
      resizeObserver.disconnect();
      themeObserver.disconnect();
      motionQuery.removeEventListener('change', syncMotion);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', resize);
      host.removeEventListener('pointermove', onPointerMove);
      host.removeEventListener('pointerleave', onPointerEnd);
      host.removeEventListener('pointerup', onPointerEnd);
      host.removeEventListener('pointercancel', onPointerEnd);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="about-silk-layer pointer-events-none absolute inset-0 h-full w-full"
    />
  );
};

export default AboutSilkCanvas;
