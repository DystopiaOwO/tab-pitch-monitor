import { frequencyToNoteInfo } from './note';
import type { PitchDetectionResult } from './types';

export interface YinOptions {
  minFreq?: number;
  maxFreq?: number;
  threshold?: number;
  rmsThreshold?: number;
  isSustaining?: boolean;
  previousFreq?: number;
}

const DEFAULT_MIN_FREQ = 80;
const DEFAULT_MAX_FREQ = 1300;
const DEFAULT_THRESHOLD = 0.25;
const SUSTAIN_THRESHOLD = 0.35;
const SUSTAIN_FALLBACK_THRESHOLD = 0.38;
const DEFAULT_RMS_THRESHOLD = 0.005;
const SUSTAIN_RMS_THRESHOLD = 0.0025;
const OCTAVE_CHECK_TOLERANCE = 0.08;
const OCTAVE_BETTER_MARGIN = 0.05;
const OCTAVE_PREV_UNSTABLE_THRESHOLD = 0.15;

export function computeRms(buffer: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buffer.length; i++) {
    const sample = buffer[i];
    sum += sample * sample;
  }
  return Math.sqrt(sum / buffer.length);
}

function semitoneDistance(freqA: number, freqB: number): number {
  return Math.abs(12 * Math.log2(freqA / freqB));
}

export function detectPitchYin(
  buffer: Float32Array,
  sampleRate: number,
  options: YinOptions = {},
): PitchDetectionResult | null {
  const minFreq = options.minFreq ?? DEFAULT_MIN_FREQ;
  const maxFreq = options.maxFreq ?? DEFAULT_MAX_FREQ;
  const isSustaining = options.isSustaining ?? false;
  const threshold = options.threshold ?? (isSustaining ? SUSTAIN_THRESHOLD : DEFAULT_THRESHOLD);
  const rmsThreshold = options.rmsThreshold ?? (isSustaining ? SUSTAIN_RMS_THRESHOLD : DEFAULT_RMS_THRESHOLD);

  if (buffer.length < 4 || sampleRate <= 0) {
    return null;
  }

  const rms = computeRms(buffer);
  if (rms < rmsThreshold) {
    return null;
  }

  const halfSize = Math.floor(buffer.length / 2);
  const minTau = Math.max(2, Math.floor(sampleRate / maxFreq));
  const maxTau = Math.min(halfSize - 1, Math.floor(sampleRate / minFreq));
  if (minTau >= maxTau) {
    return null;
  }

  const cmndf = new Float32Array(maxTau + 1);
  cmndf[0] = 1;

  let runningSum = 0;
  for (let tau = 1; tau <= maxTau; tau++) {
    let diff = 0;
    for (let j = 0; j < halfSize; j++) {
      const delta = buffer[j] - buffer[j + tau];
      diff += delta * delta;
    }
    runningSum += diff;
    cmndf[tau] = runningSum === 0 ? 1 : (diff * tau) / runningSum;
  }

  let tauEstimate = -1;
  for (let tau = minTau; tau <= maxTau; tau++) {
    if (cmndf[tau] < threshold) {
      while (tau + 1 <= maxTau && cmndf[tau + 1] < cmndf[tau]) {
        tau++;
      }
      tauEstimate = tau;
      break;
    }
  }

  if (tauEstimate === -1 && isSustaining) {
    let bestVal = SUSTAIN_FALLBACK_THRESHOLD;
    for (let tau = minTau + 1; tau < maxTau; tau++) {
      const val = cmndf[tau];
      if (val <= bestVal && val <= cmndf[tau - 1] && val <= cmndf[tau + 1]) {
        bestVal = val;
        tauEstimate = tau;
      }
    }
  }

  if (tauEstimate === -1) {
    return null;
  }

  // Octave-error guard: prefer a clear local minimum near 2 * tau (fundamental)
  const doubleTau = tauEstimate * 2;
  if (doubleTau <= maxTau) {
    const start = Math.max(minTau + 1, Math.floor(doubleTau * 0.92));
    const end = Math.min(maxTau - 1, Math.ceil(doubleTau * 1.08));
    let bestSubTau = -1;
    let bestSubVal = Number.POSITIVE_INFINITY;
    for (let tau = start; tau <= end; tau++) {
      const val = cmndf[tau];
      if (val <= cmndf[tau - 1] && val <= cmndf[tau + 1] && val < bestSubVal) {
        bestSubVal = val;
        bestSubTau = tau;
      }
    }
    if (bestSubTau !== -1) {
      const prevFreq = options.previousFreq;
      const matchesPrevFundamental =
        prevFreq !== undefined &&
        prevFreq > 0 &&
        cmndf[tauEstimate] >= OCTAVE_PREV_UNSTABLE_THRESHOLD &&
        bestSubVal <= SUSTAIN_FALLBACK_THRESHOLD &&
        semitoneDistance(sampleRate / bestSubTau, prevFreq) < 3 &&
        semitoneDistance(sampleRate / tauEstimate, prevFreq) >= 9;
      if (
        bestSubVal < cmndf[tauEstimate] - OCTAVE_BETTER_MARGIN ||
        (matchesPrevFundamental && bestSubVal <= cmndf[tauEstimate] + OCTAVE_CHECK_TOLERANCE)
      ) {
        tauEstimate = bestSubTau;
      }
    }
  }

  let refinedTau = tauEstimate;
  if (tauEstimate > 0 && tauEstimate < maxTau) {
    const s0 = cmndf[tauEstimate - 1];
    const s1 = cmndf[tauEstimate];
    const s2 = cmndf[tauEstimate + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (denom !== 0) {
      refinedTau += (s2 - s0) / denom;
    }
  }

  const frequency = sampleRate / refinedTau;
  if (!Number.isFinite(frequency) || frequency < minFreq || frequency > maxFreq) {
    return null;
  }

  const clarity = Math.max(0, Math.min(1, 1 - cmndf[tauEstimate]));
  const noteInfo = frequencyToNoteInfo(frequency);

  return {
    frequency,
    note: noteInfo.note,
    midi: noteInfo.midi,
    cents: noteInfo.cents,
    clarity,
    rms,
  };
}
