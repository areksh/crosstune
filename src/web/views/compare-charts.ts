/**
 * Compare's canvases: a spectrogram zoomed by dragging, a waveform and the
 * overlaid average spectra. DOM glue over src/ui/audio-analysis/plot.ts.
 */

import type { AverageSpectrum, Spectrogram } from "../../ui/audio-analysis/spectrum.js";
import {
  axisFraction,
  curvePoints,
  formatHz,
  frequencyTicks,
  LOG_FLOOR_HZ,
  renderSpectrogram,
  waveformColumns,
  zoomAxis,
  type Range,
} from "../../ui/audio-analysis/plot.js";
import { formatTime } from "../../ui/player/controls.js";

const LABEL_FONT = '11px "Archivo", system-ui, sans-serif';
/** Below this many pixels a drag is a click. */
const DRAG_MIN_PX = 4;
const MIN_SECONDS = 0.5;
const MIN_HZ = 200;

/** Size the canvas's backing store to its laid-out size; its context and size in device pixels. */
function fit(canvas: HTMLCanvasElement): { g: CanvasRenderingContext2D; w: number; h: number; ratio: number } | undefined {
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.round(canvas.clientWidth * ratio);
  const h = Math.round(canvas.clientHeight * ratio);
  if (w <= 0 || h <= 0) return undefined;
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const g = canvas.getContext("2d");
  return g === null ? undefined : { g, w, h, ratio };
}

function label(g: CanvasRenderingContext2D, text: string, x: number, y: number, ratio: number): void {
  g.save();
  g.font = LABEL_FONT;
  g.scale(ratio, ratio);
  g.fillStyle = "rgba(10, 11, 15, 0.7)";
  const width = g.measureText(text).width;
  g.fillRect(x / ratio - 2, y / ratio - 11, width + 4, 14);
  g.fillStyle = "#f4f4f8";
  g.fillText(text, x / ratio, y / ratio);
  g.restore();
}

export interface SpectrogramChart {
  draw(): void;
  reset(): void;
}

/**
 * A spectrogram on `canvas`: drag a rectangle to zoom in time and frequency
 * (a horizontal drag zooms time only, a vertical one frequency only),
 * double-click to see it whole. `caption` says what is in view.
 */
export function spectrogramChart(
  canvas: HTMLCanvasElement,
  spec: Spectrogram,
  caption: HTMLElement,
  log: () => boolean,
): SpectrogramChart {
  const nyquist = (spec.bins - 1) * spec.binHz;
  const seconds = spec.columns * spec.secondsPerColumn;
  const fullTime: Range = { from: 0, to: seconds };
  const fullFreq = (): Range => ({ from: log() ? LOG_FLOOR_HZ : 0, to: nyquist });
  let time = fullTime;
  let freq = fullFreq();
  let image: ImageData | undefined;
  let drag: { x: number; y: number; x2: number; y2: number } | undefined;

  const render = (): void => {
    const f = fit(canvas);
    if (f === undefined) return;
    if (log() && freq.from < LOG_FLOOR_HZ) freq = { from: LOG_FLOOR_HZ, to: freq.to };
    const pixels = renderSpectrogram(spec, time, freq, log(), f.w, f.h);
    image = new ImageData(pixels as Uint8ClampedArray<ArrayBuffer>, f.w, f.h);
    paint();
    caption.textContent =
      `${formatTime(time.from)}–${formatTime(time.to)} · ${formatHz(Math.max(0, freq.from))}–${formatHz(freq.to)}` +
      (time.from > fullTime.from || time.to < fullTime.to || freq.to < nyquist || freq.from > fullFreq().from
        ? " · double-click to see it whole"
        : " · drag to zoom");
  };

  const paint = (): void => {
    const f = fit(canvas);
    if (f === undefined || image === undefined) return;
    f.g.putImageData(image, 0, 0);
    for (const hz of frequencyTicks(freq, log())) {
      const y = (1 - axisFraction(hz, freq, log())) * f.h;
      if (y < 14 * f.ratio || y > f.h - 2) continue;
      f.g.fillStyle = "rgba(244, 244, 248, 0.25)";
      f.g.fillRect(0, Math.round(y), 8 * f.ratio, 1);
      label(f.g, formatHz(hz), 10 * f.ratio, y + 4 * f.ratio, f.ratio);
    }
    if (drag !== undefined) {
      f.g.strokeStyle = "#f4f4f8";
      f.g.lineWidth = f.ratio;
      f.g.setLineDash([4 * f.ratio, 3 * f.ratio]);
      const x = Math.min(drag.x, drag.x2) * f.ratio;
      const y = Math.min(drag.y, drag.y2) * f.ratio;
      f.g.strokeRect(x, y, Math.abs(drag.x2 - drag.x) * f.ratio, Math.abs(drag.y2 - drag.y) * f.ratio);
      f.g.setLineDash([]);
    }
  };

  const at = (event: PointerEvent): { x: number; y: number } => {
    const box = canvas.getBoundingClientRect();
    return {
      x: Math.min(box.width, Math.max(0, event.clientX - box.left)),
      y: Math.min(box.height, Math.max(0, event.clientY - box.top)),
    };
  };

  canvas.addEventListener("pointerdown", (event) => {
    const p = at(event);
    drag = { x: p.x, y: p.y, x2: p.x, y2: p.y };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (drag === undefined) return;
    const p = at(event);
    drag.x2 = p.x;
    drag.y2 = p.y;
    paint();
  });
  const end = (): void => {
    const d = drag;
    drag = undefined;
    if (d === undefined) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const wide = Math.abs(d.x2 - d.x) >= DRAG_MIN_PX;
    const tall = Math.abs(d.y2 - d.y) >= DRAG_MIN_PX;
    if (wide && w > 0) time = zoomAxis(time, d.x / w, d.x2 / w, false, fullTime, MIN_SECONDS);
    if (tall && h > 0) freq = zoomAxis(freq, 1 - d.y / h, 1 - d.y2 / h, log(), fullFreq(), MIN_HZ);
    if (wide || tall) render();
    else paint();
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  canvas.addEventListener("dblclick", () => {
    time = fullTime;
    freq = fullFreq();
    render();
  });

  return {
    draw: render,
    reset: () => {
      time = fullTime;
      freq = fullFreq();
      render();
    },
  };
}

/** A waveform overview in `colour`. */
export function drawWaveform(canvas: HTMLCanvasElement, wave: { min: Float32Array; max: Float32Array }, colour: string): void {
  const f = fit(canvas);
  if (f === undefined) return;
  f.g.clearRect(0, 0, f.w, f.h);
  f.g.fillStyle = "rgba(255, 255, 255, 0.08)";
  f.g.fillRect(0, Math.floor(f.h / 2), f.w, 1);
  f.g.fillStyle = colour;
  const mid = f.h / 2;
  waveformColumns(wave.min, wave.max, f.w).forEach(([lo, hi], x) => {
    const top = mid - Math.min(1, Math.max(-1, hi)) * mid;
    const bottom = mid - Math.min(1, Math.max(-1, lo)) * mid;
    f.g.fillRect(x, top, 1, Math.max(1, bottom - top));
  });
}

const LEVELS: Range = { from: -120, to: 0 };

/** Every song's average spectrum on one log-frequency chart. */
export function drawAverages(canvas: HTMLCanvasElement, curves: Array<{ average: AverageSpectrum; colour: string }>): void {
  const f = fit(canvas);
  if (f === undefined) return;
  f.g.clearRect(0, 0, f.w, f.h);
  const top = curves.reduce((m, c) => Math.max(m, (c.average.db.length - 1) * c.average.binHz), 0);
  const freq: Range = { from: LOG_FLOOR_HZ, to: Math.max(top, 22050) };
  f.g.fillStyle = "rgba(255, 255, 255, 0.08)";
  for (let db = LEVELS.from; db <= LEVELS.to; db += 20) {
    const y = Math.round((1 - axisFraction(db, LEVELS, false)) * (f.h - 1));
    f.g.fillRect(0, y, f.w, 1);
  }
  for (const hz of frequencyTicks(freq, true)) {
    const x = Math.round(axisFraction(hz, freq, true) * (f.w - 1));
    f.g.fillRect(x, 0, 1, f.h);
  }
  f.g.lineWidth = 1.5 * f.ratio;
  f.g.lineJoin = "round";
  for (const { average, colour } of curves) {
    const points = curvePoints(average, freq, LEVELS, true, f.w, f.h);
    if (points.length === 0) continue;
    f.g.strokeStyle = colour;
    f.g.beginPath();
    points.forEach(([x, y], i) => (i === 0 ? f.g.moveTo(x, y) : f.g.lineTo(x, y)));
    f.g.stroke();
  }
  for (const hz of frequencyTicks(freq, true)) {
    if (![20, 100, 1000, 10000].includes(hz) && hz !== 50000) continue;
    const x = axisFraction(hz, freq, true) * (f.w - 1);
    label(f.g, formatHz(hz), Math.min(f.w - 50 * f.ratio, x + 4 * f.ratio), f.h - 4 * f.ratio, f.ratio);
  }
  for (let db = LEVELS.from + 20; db < LEVELS.to; db += 40) {
    const y = (1 - axisFraction(db, LEVELS, false)) * (f.h - 1);
    label(f.g, `${db} dB`, 4 * f.ratio, y + 4 * f.ratio, f.ratio);
  }
}
