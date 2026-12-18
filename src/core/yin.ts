import { frequencyToNoteInfo } from './note';
import type { PitchDetectionResult } from './types';

export interface YinOptions {
  minFreq?: number;
  maxFreq?: number;
  threshold?: number;
  rmsThreshold?: number;
}

const DEFAULT_MIN_FREQ = 50;
const DEFAULT_MAX_FREQ = 2000;
const DEFAULT_THRESHOLD = 0.15;
const DEFAULT_RMS_THRESHOLD = 0.01;

export function computeRms(buffer: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buffer.length; i++) {
    const sample = buffer[i];
    sum += sample * sample;
  }
  return Math.sqrt(sum / buffer.length);
}

export function detectPitchYin(
  buffer: Float32Array,
  sampleRate: number,
  options: YinOptions = {},
): PitchDetectionResult | null {
  const minFreq = options.minFreq ?? DEFAULT_MIN_FREQ;
  const maxFreq = options.maxFreq ?? DEFAULT_MAX_FREQ;
  const threshold = options.threshold ?? DEFAULT_THRESHOLD;
  const rmsThreshold = options.rmsThreshold ?? DEFAULT_RMS_THRESHOLD;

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

  if (tauEstimate === -1) {
    return null;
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
