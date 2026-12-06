'use client';

import { useEffect, useRef, type MutableRefObject } from 'react';

export type PlasmaVoicePhase =
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'tool_running'
  | 'fallback'
  | 'error';

type Rgb = [number, number, number];

interface ThemeRgbPalette {
  isDark: boolean;
  primary: Rgb;
  success: Rgb;
  info: Rgb;
  warning: Rgb;
  muted: Rgb;
  teal: Rgb;
  violet: Rgb;
  gold: Rgb;
  bright: Rgb;
}

/** Resolve a semantic CSS custom property to [r, g, b] via a 1x1 offscreen canvas (zero raw hex). */
function readCssTokenRgb(
  probeCtx: CanvasRenderingContext2D | null,
  styles: CSSStyleDeclaration,
  token: string,
  fallback: Rgb,
): Rgb {
  const value = styles.getPropertyValue(token).trim();
  if (!value || !probeCtx) return fallback;
  probeCtx.clearRect(0, 0, 1, 1);
  probeCtx.fillStyle = value;
  probeCtx.fillRect(0, 0, 1, 1);
  const px = probeCtx.getImageData(0, 0, 1, 1).data;
  if (px[3] === 0) return fallback;
  return [px[0], px[1], px[2]];
}

function readThemePalette(): ThemeRgbPalette {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const probe = document.createElement('canvas');
  probe.width = 1;
  probe.height = 1;
  const probeCtx = probe.getContext('2d', { willReadFrequently: true });
  const isDark = root.dataset.theme !== 'light';

  return {
    isDark,
    primary: readCssTokenRgb(probeCtx, styles, '--color-primary', [228, 0, 43]),
    success: readCssTokenRgb(probeCtx, styles, '--color-success', [52, 211, 153]),
    info: readCssTokenRgb(probeCtx, styles, '--color-info', [59, 130, 246]),
    warning: readCssTokenRgb(probeCtx, styles, '--color-warning', [255, 176, 32]),
    muted: readCssTokenRgb(probeCtx, styles, '--color-muted', [155, 168, 199]),
    teal: readCssTokenRgb(probeCtx, styles, '--color-accent-teal', [45, 212, 191]),
    violet: readCssTokenRgb(probeCtx, styles, '--color-accent-violet', [168, 85, 247]),
    gold: readCssTokenRgb(probeCtx, styles, '--color-accent-gold', [255, 176, 32]),
    bright: readCssTokenRgb(probeCtx, styles, '--color-brand-white', [255, 255, 255]),
  };
}

function lerp(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}

function rgba(rgb: Rgb, alpha: number): string {
  return `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${alpha})`;
}

/** Trace a smooth C1-continuous organic membrane using quadratic midpoint curves. */
function traceFluidMembrane(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  baseRadius: number,
  vertices: number,
  phase: number,
  ampLow: number,
  ampHigh: number,
  harmA: number,
  harmB: number,
  harmC: number,
) {
  const pts: [number, number][] = [];
  for (let i = 0; i < vertices; i++) {
    const theta = (i / vertices) * Math.PI * 2;
    const wave1 = Math.sin(theta * harmA + phase) * ampLow;
    const wave2 = Math.cos(theta * harmB - phase * 1.38) * (ampLow * 0.62);
    const wave3 = Math.sin(theta * harmC + phase * 2.15) * ampHigh;
    const r = baseRadius + wave1 + wave2 + wave3;
    pts.push([cx + Math.cos(theta) * r, cy + Math.sin(theta) * r]);
  }
  ctx.beginPath();
  for (let i = 0; i < vertices; i++) {
    const curr = pts[i];
    const next = pts[(i + 1) % vertices];
    const mx = (curr[0] + next[0]) / 2;
    const my = (curr[1] + next[1]) / 2;
    if (i === 0) {
      const prev = pts[vertices - 1];
      ctx.moveTo((prev[0] + curr[0]) / 2, (prev[1] + curr[1]) / 2);
    }
    ctx.quadraticCurveTo(curr[0], curr[1], mx, my);
  }
  ctx.closePath();
}

function sampleAudioBands(
  analyser: AnalyserNode | null,
  buffer: Uint8Array<ArrayBuffer>,
): { low: number; mid: number; high: number } | null {
  if (!analyser) return null;
  analyser.getByteFrequencyData(buffer);
  const len = Math.min(buffer.length, analyser.frequencyBinCount);
  if (len < 6) return null;
  let lowSum = 0;
  let midSum = 0;
  let highSum = 0;
  const lowEnd = Math.max(2, Math.floor(len * 0.25));
  const midEnd = Math.max(lowEnd + 2, Math.floor(len * 0.65));
  for (let i = 0; i < lowEnd; i++) lowSum += buffer[i];
  for (let i = lowEnd; i < midEnd; i++) midSum += buffer[i];
  for (let i = midEnd; i < len; i++) highSum += buffer[i];
  return {
    low: Math.min(1, lowSum / (lowEnd * 185)),
    mid: Math.min(1, midSum / ((midEnd - lowEnd) * 165)),
    high: Math.min(1, highSum / (Math.max(1, len - midEnd) * 145)),
  };
}

export function VoicePlasmaBlob({
  phase,
  muted,
  size = 64,
  inputAnalyserRef,
  outputAnalyserRef,
}: {
  phase: PlasmaVoicePhase;
  muted: boolean;
  size?: number;
  inputAnalyserRef?: MutableRefObject<AnalyserNode | null>;
  outputAnalyserRef?: MutableRefObject<AnalyserNode | null>;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const phaseRef = useRef(phase);
  const mutedRef = useRef(muted);
  phaseRef.current = phase;
  mutedRef.current = muted;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pxSize = Math.round(size * dpr);
    canvas.width = pxSize;
    canvas.height = pxSize;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let palette = readThemePalette();
    const themeObserver = new MutationObserver(() => {
      palette = readThemePalette();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });

    const curP: Rgb = [...palette.primary];
    const curS: Rgb = [...palette.gold];
    const curT: Rgb = [...palette.info];
    let smoothLow = 0.2;
    let smoothMid = 0.2;
    let smoothHigh = 0.12;
    let driftX = 0;
    let driftY = 0;
    let t = 0;
    let lastTs = performance.now();
    let rafId = 0;
    const audioBuf = new Uint8Array(new ArrayBuffer(64));

    const targetColors = (p: PlasmaVoicePhase, isMuted: boolean): {
      p: Rgb;
      s: Rgb;
      t: Rgb;
      speed: number;
      idleLow: number;
      idleMid: number;
    } => {
      if (isMuted && (p === 'listening' || p === 'speaking' || p === 'thinking')) {
        return { p: palette.muted, s: palette.info, t: palette.muted, speed: 0.45, idleLow: 0.08, idleMid: 0.05 };
      }
      switch (p) {
        case 'speaking':
          return { p: palette.success, s: palette.teal, t: palette.primary, speed: 1.55, idleLow: 0.26, idleMid: 0.24 };
        case 'tool_running':
          return { p: palette.info, s: palette.teal, t: palette.success, speed: 2.25, idleLow: 0.34, idleMid: 0.28 };
        case 'thinking':
          return { p: palette.violet, s: palette.primary, t: palette.info, speed: 1.85, idleLow: 0.28, idleMid: 0.22 };
        case 'connecting':
          return { p: palette.primary, s: palette.violet, t: palette.info, speed: 1.15, idleLow: 0.2, idleMid: 0.16 };
        case 'fallback':
        case 'error':
          return { p: palette.warning, s: palette.primary, t: palette.gold, speed: 0.7, idleLow: 0.14, idleMid: 0.1 };
        case 'listening':
        default:
          return { p: palette.primary, s: palette.gold, t: palette.info, speed: 1.05, idleLow: 0.16, idleMid: 0.12 };
      }
    };

    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;

      const activePhase = phaseRef.current;
      const isMuted = mutedRef.current;
      const goal = targetColors(activePhase, isMuted);
      t += reducedMotion ? dt * 0.18 : dt * goal.speed;

      // Smooth exponential palette interpolation
      for (let i = 0; i < 3; i++) {
        curP[i] = lerp(curP[i], goal.p[i], 0.09);
        curS[i] = lerp(curS[i], goal.s[i], 0.09);
        curT[i] = lerp(curT[i], goal.t[i], 0.09);
      }

      // Live dual-stream WebAudio energy (uses remote AI audio when speaking, local mic when listening)
      const activeAnalyser =
        activePhase === 'speaking'
          ? (outputAnalyserRef?.current ?? inputAnalyserRef?.current ?? null)
          : !isMuted && activePhase === 'listening'
            ? (inputAnalyserRef?.current ?? null)
            : null;
      const bands = sampleAudioBands(activeAnalyser, audioBuf);

      const breathing = 0.5 + 0.5 * Math.sin(t * 2.1);
      const targetLow =
        bands && bands.low > 0.03
          ? Math.max(goal.idleLow * 0.6, bands.low)
          : goal.idleLow + breathing * (activePhase === 'speaking' ? 0.22 : 0.1);
      const targetMid =
        bands && bands.mid > 0.03
          ? Math.max(goal.idleMid * 0.5, bands.mid)
          : goal.idleMid + Math.abs(Math.sin(t * 3.4)) * 0.12;
      const targetHigh =
        bands && bands.high > 0.02
          ? bands.high
          : goal.idleMid * 0.45 + Math.abs(Math.cos(t * 4.7)) * 0.08;

      smoothLow = lerp(smoothLow, targetLow, 0.2);
      smoothMid = lerp(smoothMid, targetMid, 0.22);
      smoothHigh = lerp(smoothHigh, targetHigh, 0.26);

      // Weighted liquid-core inertia drift
      const targetDriftX = Math.cos(t * 1.15) * (pxSize * 0.035) * (0.6 + smoothMid);
      const targetDriftY = Math.sin(t * 1.45) * (pxSize * 0.035) * (0.6 + smoothMid);
      driftX = lerp(driftX, targetDriftX, 0.08);
      driftY = lerp(driftY, targetDriftY, 0.08);

      const cx = pxSize / 2;
      const cy = pxSize / 2;
      const unit = pxSize / 288; // normalized geometry so 64px dock & 160px hero look identical

      ctx.clearRect(0, 0, pxSize, pxSize);

      // 1. Soft outer atmospheric halo
      const haloR = (118 + smoothLow * 22) * unit;
      const halo = ctx.createRadialGradient(cx, cy, 14 * unit, cx, cy, haloR);
      halo.addColorStop(0, rgba(curP, palette.isDark ? 0.34 + smoothLow * 0.18 : 0.24 + smoothLow * 0.14));
      halo.addColorStop(0.58, rgba(curS, palette.isDark ? 0.14 : 0.1));
      halo.addColorStop(1, rgba(curT, 0));
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, pxSize, pxSize);

      ctx.save();
      ctx.globalCompositeOperation = palette.isDark ? 'screen' : 'source-over';

      // 2. Primary deep fluid membrane (bass-driven body)
      const r1 = (70 + smoothLow * 24) * unit;
      traceFluidMembrane(
        ctx,
        cx,
        cy,
        r1,
        44,
        t * 1.25,
        (7 + smoothMid * 15) * unit,
        (2 + smoothHigh * 7) * unit,
        3,
        5,
        7,
      );
      const grad1 = ctx.createRadialGradient(
        cx - 22 * unit + driftX,
        cy - 22 * unit + driftY,
        8 * unit,
        cx,
        cy,
        r1 + 26 * unit,
      );
      grad1.addColorStop(0, rgba(curS, 0.92));
      grad1.addColorStop(0.52, rgba(curP, 0.82));
      grad1.addColorStop(1, rgba(curT, palette.isDark ? 0.14 : 0.22));
      ctx.fillStyle = grad1;
      ctx.fill();

      // 3. Counter-rotating iridescent secondary membrane
      const r2 = (58 + smoothLow * 20) * unit;
      traceFluidMembrane(
        ctx,
        cx + driftX * 0.55,
        cy + driftY * 0.55,
        r2,
        44,
        -t * 1.75 + 1.3,
        (6 + smoothMid * 13) * unit,
        (1.8 + smoothHigh * 6) * unit,
        4,
        2,
        6,
      );
      const grad2 = ctx.createRadialGradient(
        cx + 18 * unit,
        cy + 16 * unit,
        6 * unit,
        cx,
        cy,
        r2 + 22 * unit,
      );
      grad2.addColorStop(0, rgba(curT, 0.84));
      grad2.addColorStop(0.58, rgba(curP, 0.68));
      grad2.addColorStop(1, rgba(curS, 0.04));
      ctx.fillStyle = grad2;
      ctx.fill();

      // 4. Chromatic liquid caustic rim stroke (gives liquid-glass depth)
      traceFluidMembrane(
        ctx,
        cx - driftX * 0.35,
        cy - driftY * 0.35,
        (56 + smoothLow * 18) * unit,
        48,
        t * 2.1 + 0.6,
        (5 + smoothMid * 11) * unit,
        (2.4 + smoothHigh * 8) * unit,
        3,
        4,
        6,
      );
      ctx.strokeStyle = rgba(palette.bright, palette.isDark ? 0.34 + smoothHigh * 0.22 : 0.45);
      ctx.lineWidth = Math.max(1.2, 2.2 * unit);
      ctx.stroke();

      // 5. Luminous floating plasma nucleus
      const r3 = (34 + smoothLow * 14) * unit;
      traceFluidMembrane(
        ctx,
        cx + driftX * 0.85,
        cy + driftY * 0.85,
        r3,
        32,
        t * 2.4,
        (3 + smoothMid * 6.5) * unit,
        (1 + smoothHigh * 3.5) * unit,
        3,
        5,
        4,
      );
      const grad3 = ctx.createRadialGradient(
        cx - 8 * unit + driftX,
        cy - 10 * unit + driftY,
        2 * unit,
        cx + driftX * 0.8,
        cy + driftY * 0.8,
        r3 + 12 * unit,
      );
      grad3.addColorStop(0, rgba(palette.bright, 0.96));
      grad3.addColorStop(0.45, rgba(curS, 0.78));
      grad3.addColorStop(1, rgba(curP, 0));
      ctx.fillStyle = grad3;
      ctx.fill();

      // 6. Soft specular glass glint
      ctx.beginPath();
      ctx.ellipse(
        cx - 18 * unit + driftX * 0.4,
        cy - 26 * unit + driftY * 0.4,
        22 * unit,
        10 * unit,
        -0.48,
        0,
        Math.PI * 2,
      );
      const spec = ctx.createLinearGradient(
        cx - 32 * unit,
        cy - 38 * unit,
        cx - 6 * unit,
        cy - 14 * unit,
      );
      spec.addColorStop(0, rgba(palette.bright, 0.42));
      spec.addColorStop(1, rgba(palette.bright, 0));
      ctx.fillStyle = spec;
      ctx.fill();

      ctx.restore();

      if (!reducedMotion) {
        rafId = requestAnimationFrame(draw);
      }
    };

    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      themeObserver.disconnect();
    };
  }, [size, inputAnalyserRef, outputAnalyserRef]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="coplan-plasma-canvas"
      style={{ width: size, height: size }}
      data-testid="coplan-plasma-visualizer"
    />
  );
}
