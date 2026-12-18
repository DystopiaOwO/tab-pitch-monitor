import { describe, expect, it } from 'vitest';
import { computeStats, formatCsv, updateStatsWithEntry, emptyStats } from '../src/core/session';
import { PitchStabilizer } from '../src/core/stabilizer';
import type { PitchLogEntry } from '../src/core/types';
import { detectPitchYin } from '../src/core/yin';

function createSineWave(frequency: number, sampleRate: number, length: number, amplitude = 0.5): Float32Array {
  const buf = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    buf[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / sampleRate);
  }
  return buf;
}

describe('YIN pitch detection', () => {
  const sampleRate = 48000;
  const bufferSize = 4096;

  it.each([
    { freq: 130.81, expectedNote: 'C3', expectedMidi: 48 },
    { freq: 440.0, expectedNote: 'A4', expectedMidi: 69 },
    { freq: 493.88, expectedNote: 'B4', expectedMidi: 71 },
  ])('detects $expectedNote ($freq Hz) accurately', ({ freq, expectedNote, expectedMidi }) => {
    const buffer = createSineWave(freq, sampleRate, bufferSize);
    const result = detectPitchYin(buffer, sampleRate);

    expect(result).not.toBeNull();
    expect(result!.note).toBe(expectedNote);
    expect(result!.midi).toBe(expectedMidi);
    expect(Math.abs(result!.frequency - freq)).toBeLessThan(1.0);
    expect(Math.abs(result!.cents)).toBeLessThanOrEqual(5);
    expect(result!.clarity).toBeGreaterThan(0.9);
  });

  it('filters silence and sub-threshold signals', () => {
    const silence = new Float32Array(bufferSize);
    expect(detectPitchYin(silence, sampleRate)).toBeNull();

    const quiet = createSineWave(440, sampleRate, bufferSize, 0.002);
    expect(detectPitchYin(quiet, sampleRate)).toBeNull();
  });
});

describe('PitchStabilizer', () => {
  it('suppresses single-frame spike and emits on consecutive frames', () => {
    const stabilizer = new PitchStabilizer({ minConsecutive: 2 });
    const a4 = detectPitchYin(createSineWave(440, 48000, 4096), 48000)!;
    const c3 = detectPitchYin(createSineWave(130.81, 48000, 4096), 48000)!;

    expect(stabilizer.push(c3)).toBeNull();
    expect(stabilizer.push(a4)).toBeNull();
    const stable = stabilizer.push(a4);
    expect(stable).not.toBeNull();
    expect(stable!.note).toBe('A4');
  });
});

describe('Session stats and CSV export', () => {
  const entries: PitchLogEntry[] = [
    { timestamp: 1700000000000, elapsedSec: 0.0, note: 'C3', midi: 48, frequencyHz: 130.81, cents: 0 },
    { timestamp: 1700000000500, elapsedSec: 0.5, note: 'B4', midi: 71, frequencyHz: 493.88, cents: 0 },
    { timestamp: 1700000001000, elapsedSec: 1.0, note: 'A4', midi: 69, frequencyHz: 440.0, cents: 0 },
  ];

  it('computes min, max, and count stats', () => {
    const stats = computeStats(entries);
    expect(stats.count).toBe(3);
    expect(stats.minEntry?.note).toBe('C3');
    expect(stats.maxEntry?.note).toBe('B4');

    let incremental = emptyStats();
    for (const entry of entries) {
      incremental = updateStatsWithEntry(incremental, entry);
    }
    expect(incremental).toEqual(stats);
  });

  it('formats CSV with expected header and rows', () => {
    const csv = formatCsv(entries);
    const lines = csv.split('\n');
    expect(lines[0]).toBe('timestamp,elapsed_sec,note,midi,frequency_hz');
    expect(lines).toHaveLength(4);
    expect(lines[1]).toBe('2023-11-14T22:13:20.000Z,0.00,C3,48,130.81');
    expect(lines[2]).toBe('2023-11-14T22:13:20.500Z,0.50,B4,71,493.88');
    expect(lines[3]).toBe('2023-11-14T22:13:21.000Z,1.00,A4,69,440.00');
  });
});
