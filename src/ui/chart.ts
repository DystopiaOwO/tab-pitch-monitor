import type { PitchLogEntry } from '../core/types';

const MIN_MIDI = 36; // C2
const MAX_MIDI = 84; // C6
const WINDOW_SEC = 30;
const REFERENCE_NOTES = [
  { midi: 36, label: 'C2' },
  { midi: 48, label: 'C3' },
  { midi: 60, label: 'C4' },
  { midi: 72, label: 'C5' },
  { midi: 84, label: 'C6' },
];

export class PitchChart {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Failed to acquire 2D context for pitch chart.');
    }
    this.ctx = context;
  }

  render(entries: readonly PitchLogEntry[], nowElapsedSec?: number): void {
    const dpr = window.devicePixelRatio || 1;
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(280, Math.floor(rect.width || this.canvas.width));
    const height = Math.max(160, Math.floor(rect.height || this.canvas.height));

    if (this.canvas.width !== width * dpr || this.canvas.height !== height * dpr) {
      this.canvas.width = width * dpr;
      this.canvas.height = height * dpr;
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);

    // Background
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, width, height);

    const padLeft = 34;
    const padRight = 12;
    const padTop = 12;
    const padBottom = 22;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    const midiToY = (midi: number): number => {
      const clamped = Math.max(MIN_MIDI, Math.min(MAX_MIDI, midi));
      const ratio = (clamped - MIN_MIDI) / (MAX_MIDI - MIN_MIDI);
      return padTop + plotH * (1 - ratio);
    };

    // Grid & Y-axis labels (C2..C6)
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const ref of REFERENCE_NOTES) {
      const y = midiToY(ref.midi);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(width - padRight, y);
      ctx.stroke();

      ctx.fillStyle = '#94a3b8';
      ctx.fillText(ref.label, padLeft - 6, y);
    }

    const latestElapsed =
      nowElapsedSec ?? (entries.length > 0 ? entries[entries.length - 1].elapsedSec : WINDOW_SEC);
    const maxSec = Math.max(WINDOW_SEC, latestElapsed);
    const minSec = maxSec - WINDOW_SEC;

    // X-axis time ticks
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i <= 3; i++) {
      const t = minSec + (WINDOW_SEC * i) / 3;
      const x = padLeft + (plotW * i) / 3;
      ctx.fillStyle = '#64748b';
      ctx.fillText(`${t.toFixed(0)}s`, x, height - padBottom + 5);
    }

    // Plot curve
    const visible = entries.filter((e) => e.elapsedSec >= minSec - 0.5 && e.elapsedSec <= maxSec);
    if (visible.length > 0) {
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.beginPath();

      let started = false;
      let prevTime = 0;
      for (const entry of visible) {
        const exactMidi = entry.midi + entry.cents / 100;
        const x = padLeft + ((entry.elapsedSec - minSec) / WINDOW_SEC) * plotW;
        const y = midiToY(exactMidi);

        if (!started || entry.elapsedSec - prevTime > 0.6) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
        prevTime = entry.elapsedSec;
      }
      ctx.stroke();

      // Highlight last point
      const last = visible[visible.length - 1];
      const lx = padLeft + ((last.elapsedSec - minSec) / WINDOW_SEC) * plotW;
      const ly = midiToY(last.midi + last.cents / 100);
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.arc(lx, ly, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    ctx.restore();
  }
}
