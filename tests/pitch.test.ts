import { afterEach, describe, expect, it, vi } from 'vitest';
import { TabAudioCapture } from '../src/audio/capture';
import { computeStats, formatCsv, updateStatsWithEntry, emptyStats } from '../src/core/session';
import { PitchStabilizer } from '../src/core/stabilizer';
import type { PitchLogEntry } from '../src/core/types';
import { detectPitchYin } from '../src/core/yin';
import { isCapturableTabUrl } from '../src/extension/messages';

function createSineWave(frequency: number, sampleRate: number, length: number, amplitude = 0.5): Float32Array {
  const buf = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    buf[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / sampleRate);
  }
  return buf;
}

function createHarmonicWave(
  fundamental: number,
  sampleRate: number,
  length: number,
  harmonics: ReadonlyArray<{ ratio: number; amplitude: number }>,
): Float32Array {
  const buf = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    let sample = 0;
    for (const h of harmonics) {
      sample += h.amplitude * Math.sin((2 * Math.PI * fundamental * h.ratio * i) / sampleRate);
    }
    buf[i] = sample;
  }
  return buf;
}

function addDeterministicNoise(buffer: Float32Array, amplitude: number): Float32Array {
  const out = new Float32Array(buffer.length);
  let seed = 0x12345678;
  for (let i = 0; i < buffer.length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const noise = ((seed / 0xffffffff) * 2 - 1) * amplitude;
    out[i] = buffer[i] + noise;
  }
  return out;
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

  it('tracks fundamental instead of locking onto strong 2x/3x harmonics', () => {
    const harmonic = createHarmonicWave(220, sampleRate, bufferSize, [
      { ratio: 1, amplitude: 0.2 },
      { ratio: 2, amplitude: 0.5 },
      { ratio: 3, amplitude: 0.35 },
    ]);
    const result = detectPitchYin(harmonic, sampleRate);
    expect(result).not.toBeNull();
    expect(result!.note).toBe('A3');
    expect(Math.abs(result!.frequency - 220)).toBeLessThan(1.5);
  });

  it('keeps detecting low-volume sustain only when isSustaining is true', () => {
    // Peak amplitude 0.0056 => RMS ~0.004
    const sustain = createSineWave(329.63, sampleRate, bufferSize, 0.0056);
    expect(detectPitchYin(sustain, sampleRate, { isSustaining: false })).toBeNull();

    const result = detectPitchYin(sustain, sampleRate, { isSustaining: true });
    expect(result).not.toBeNull();
    expect(result!.note).toBe('E4');
  });

  it('detects pitch in noisy mix with lower SNR', () => {
    const clean = createSineWave(293.66, sampleRate, bufferSize, 0.25);
    const noisy = addDeterministicNoise(clean, 0.14);
    const result = detectPitchYin(noisy, sampleRate);
    expect(result).not.toBeNull();
    expect(result!.note).toBe('D4');
    expect(Math.abs(result!.frequency - 293.66)).toBeLessThan(8.0);
  });

  it('switches from A4 to A5 after two consecutive frames in YIN + stabilizer loop', () => {
    const stabilizer = new PitchStabilizer({ minConsecutive: 2 });
    const a4Wave = createSineWave(440, sampleRate, bufferSize);
    const a5Wave = createSineWave(880, sampleRate, bufferSize);
    const step = (buf: Float32Array) =>
      stabilizer.push(detectPitchYin(buf, sampleRate, { isSustaining: stabilizer.isTracking }));

    expect(step(a4Wave)).toBeNull();
    expect(step(a4Wave)?.note).toBe('A4');
    expect(stabilizer.isTracking).toBe(true);

    // First A5 frame is held back for confirmation; second switches cleanly to A5
    expect(step(a5Wave)).toBeNull();
    const switched = step(a5Wave);
    expect(switched).not.toBeNull();
    expect(switched!.note).toBe('A5');
    expect(Math.abs(switched!.frequency - 880)).toBeLessThan(1.5);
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

  it('tracks continuous pitch slide without locking on initial note', () => {
    const stabilizer = new PitchStabilizer({ minConsecutive: 2, maxSemitoneJump: 2 });
    const freqs = [261.63, 277.18, 293.66, 311.13, 329.63, 349.23]; // C4 -> F4
    const frames = freqs.map((f) => detectPitchYin(createSineWave(f, 48000, 4096), 48000)!);

    expect(stabilizer.push(frames[0])).toBeNull();
    for (let i = 1; i < frames.length; i++) {
      const out = stabilizer.push(frames[i]);
      expect(out).not.toBeNull();
      expect(out!.midi).toBe(frames[i].midi);
    }
    expect(stabilizer.isTracking).toBe(true);
    expect(stabilizer.lastFrequency).toBeCloseTo(frames[frames.length - 1].frequency, 2);
  });

  it('keeps streak across brief dropped frames without fabricating pitch', () => {
    const stabilizer = new PitchStabilizer({ minConsecutive: 2, maxMissedFrames: 2 });
    const a4 = detectPitchYin(createSineWave(440, 48000, 4096), 48000)!;

    expect(stabilizer.push(a4)).toBeNull();
    expect(stabilizer.push(a4)?.note).toBe('A4');

    // 1-2 missed frames return null but preserve tracking streak
    expect(stabilizer.push(null)).toBeNull();
    expect(stabilizer.isTracking).toBe(true);
    expect(stabilizer.push(a4)?.note).toBe('A4');

    // Exceeding maxMissedFrames resets streak
    expect(stabilizer.push(null)).toBeNull();
    expect(stabilizer.push(null)).toBeNull();
    expect(stabilizer.push(null)).toBeNull();
    expect(stabilizer.isTracking).toBe(false);
    expect(stabilizer.push(a4)).toBeNull();
  });

  it('suppresses single-frame octave glitch and switches only after two consecutive frames', () => {
    const stabilizer = new PitchStabilizer({ minConsecutive: 2 });
    const a4 = detectPitchYin(createSineWave(440, 48000, 4096), 48000)!;
    const a5 = detectPitchYin(createSineWave(880, 48000, 4096), 48000)!;

    expect(stabilizer.push(a4)).toBeNull();
    expect(stabilizer.push(a4)?.note).toBe('A4');

    // Single-frame octave jump is suppressed
    expect(stabilizer.push(a5)).toBeNull();
    expect(stabilizer.push(a4)?.note).toBe('A4');

    // Two consecutive octave frames switch target
    expect(stabilizer.push(a5)).toBeNull();
    expect(stabilizer.push(a5)?.note).toBe('A5');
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

describe('isCapturableTabUrl', () => {
  it.each([
    'chrome://settings',
    'edge://extensions',
    'about:blank',
    'chrome-extension://abcdef/sidepanel.html',
    'https://chromewebstore.google.com/detail/example',
    'https://chrome.google.com/webstore/detail/example',
  ])('rejects restricted URL %s', (url) => {
    expect(isCapturableTabUrl(url)).toBe(false);
  });

  it.each([
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'http://localhost:3000',
    undefined,
  ])('allows capturable URL %s', (url) => {
    expect(isCapturableTabUrl(url)).toBe(true);
  });
});

describe('TabAudioCapture.startWithStream', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setupMockAudioEnv() {
    const connect = vi.fn();
    const close = vi.fn().mockResolvedValue(undefined);
    const destination = { kind: 'destination' };
    const analyser = { fftSize: 0, getFloatTimeDomainData: vi.fn() };
    const source = { connect };
    const trackStop = vi.fn();
    const stream = { getTracks: () => [{ stop: trackStop }] } as unknown as MediaStream;

    class MockAudioContext {
      sampleRate = 48000;
      destination = destination;
      createMediaStreamSource = vi.fn(() => source);
      createAnalyser = vi.fn(() => analyser);
      close = close;
    }

    vi.stubGlobal('AudioContext', MockAudioContext);
    vi.stubGlobal('window', {
      setInterval: vi.fn(() => 1),
      clearInterval: vi.fn(),
    });

    return { connect, close, destination, analyser, trackStop, stream };
  }

  it('does not connect to destination when passthroughToDestination is false', async () => {
    const env = setupMockAudioEnv();
    const capture = new TabAudioCapture();
    await capture.startWithStream(env.stream, { onPitch: vi.fn() }, { passthroughToDestination: false });

    expect(env.connect).toHaveBeenCalledTimes(1);
    expect(env.connect).toHaveBeenCalledWith(env.analyser);
    expect(env.connect).not.toHaveBeenCalledWith(env.destination);

    capture.stop();
    expect(env.trackStop).toHaveBeenCalledTimes(1);
    expect(env.close).toHaveBeenCalledTimes(1);
  });

  it('connects to destination by default', async () => {
    const env = setupMockAudioEnv();
    const capture = new TabAudioCapture();
    await capture.startWithStream(env.stream, { onPitch: vi.fn() });

    expect(env.connect).toHaveBeenCalledWith(env.analyser);
    expect(env.connect).toHaveBeenCalledWith(env.destination);

    capture.stop();
  });

  it('inserts bandpass filters on analysis branch only and polls at 40ms', async () => {
    const sourceConnect = vi.fn();
    const highPassConnect = vi.fn();
    const lowPassConnect = vi.fn();
    const close = vi.fn().mockResolvedValue(undefined);
    const destination = { kind: 'destination' };
    const analyser = { fftSize: 0, getFloatTimeDomainData: vi.fn() };
    const source = { connect: sourceConnect };
    const trackStop = vi.fn();
    const stream = { getTracks: () => [{ stop: trackStop }] } as unknown as MediaStream;

    const filters: Array<{ type: string; frequency: { value: number }; Q: { value: number }; connect: ReturnType<typeof vi.fn> }> = [];
    class MockAudioContextWithFilters {
      sampleRate = 48000;
      destination = destination;
      createMediaStreamSource = vi.fn(() => source);
      createAnalyser = vi.fn(() => analyser);
      createBiquadFilter = vi.fn(() => {
        const node = {
          type: '',
          frequency: { value: 0 },
          Q: { value: 0 },
          connect: filters.length === 0 ? highPassConnect : lowPassConnect,
        };
        filters.push(node);
        return node;
      });
      close = close;
    }

    const setIntervalSpy = vi.fn(() => 7);
    vi.stubGlobal('AudioContext', MockAudioContextWithFilters);
    vi.stubGlobal('window', { setInterval: setIntervalSpy, clearInterval: vi.fn() });

    const capture = new TabAudioCapture();
    await capture.startWithStream(stream, { onPitch: vi.fn() }, { passthroughToDestination: true });

    expect(filters).toHaveLength(2);
    expect(filters[0]).toMatchObject({ type: 'highpass', frequency: { value: 90 }, Q: { value: 0.707 } });
    expect(filters[1]).toMatchObject({ type: 'lowpass', frequency: { value: 1300 }, Q: { value: 0.707 } });
    expect(sourceConnect).toHaveBeenCalledWith(filters[0]);
    expect(highPassConnect).toHaveBeenCalledWith(filters[1]);
    expect(lowPassConnect).toHaveBeenCalledWith(analyser);
    expect(sourceConnect).toHaveBeenCalledWith(destination);
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 40);

    capture.stop();
  });
});
