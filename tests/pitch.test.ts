import { afterEach, describe, expect, it, vi } from 'vitest';
import { TabAudioCapture } from '../src/audio/capture';
import {
  DEFAULT_FILTER_PROFILE,
  FILTER_PRESETS,
  getPresetProfile,
  sanitizeFilterProfile,
} from '../src/core/filter-profile';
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
  });

  it('supports hot-updating minClarity and maxMissedFrames without resetting streak', () => {
    const stabilizer = new PitchStabilizer({ minConsecutive: 2, minClarity: 0.5, maxMissedFrames: 3 });
    const a4 = detectPitchYin(createSineWave(440, 48000, 4096), 48000)!;

    expect(stabilizer.push(a4)).toBeNull();
    expect(stabilizer.push(a4)?.note).toBe('A4');
    expect(stabilizer.isTracking).toBe(true);

    // Hot-update keeps current tracking streak alive
    stabilizer.updateOptions({ minClarity: 0.99, maxMissedFrames: 0 });
    expect(stabilizer.isTracking).toBe(true);

    // Low-clarity frame now resets immediately under maxMissedFrames=0
    expect(stabilizer.push({ ...a4, clarity: 0.7 })).toBeNull();
    expect(stabilizer.isTracking).toBe(false);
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

  it('inserts 4-stage analysis filter chain and supports hot updateProfile', async () => {
    const sourceConnect = vi.fn();
    const close = vi.fn().mockResolvedValue(undefined);
    const destination = { kind: 'destination' };
    const analyser = { fftSize: 0, getFloatTimeDomainData: vi.fn() };
    const source = { connect: sourceConnect };
    const trackStop = vi.fn();
    const stream = { getTracks: () => [{ stop: trackStop }] } as unknown as MediaStream;

    const filters: Array<{
      type: string;
      frequency: { value: number };
      Q: { value: number };
      gain: { value: number };
      connect: ReturnType<typeof vi.fn>;
    }> = [];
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
          gain: { value: 0 },
          connect: vi.fn(),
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

    expect(filters).toHaveLength(4);
    expect(filters[0]).toMatchObject({ type: 'highpass', frequency: { value: 120 }, Q: { value: 0.707 } });
    expect(filters[1]).toMatchObject({ type: 'highpass', frequency: { value: 120 }, Q: { value: 0.707 } });
    expect(filters[2]).toMatchObject({
      type: 'peaking',
      frequency: { value: 260 },
      Q: { value: 1.2 },
      gain: { value: -3 },
    });
    expect(filters[3]).toMatchObject({ type: 'lowpass', frequency: { value: 1200 }, Q: { value: 0.707 } });
    expect(sourceConnect).toHaveBeenCalledWith(filters[0]);
    expect(filters[0].connect).toHaveBeenCalledWith(filters[1]);
    expect(filters[1].connect).toHaveBeenCalledWith(filters[2]);
    expect(filters[2].connect).toHaveBeenCalledWith(filters[3]);
    expect(filters[3].connect).toHaveBeenCalledWith(analyser);
    expect(sourceConnect).toHaveBeenCalledWith(destination);
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 40);

    // Hot-switch to vocal-female without restarting capture
    capture.updateProfile(getPresetProfile('vocal-female'));
    expect(filters[0]).toMatchObject({ type: 'highpass', frequency: { value: 140 } });
    expect(filters[1]).toMatchObject({ type: 'allpass', frequency: { value: 140 } });
    expect(filters[2]).toMatchObject({ type: 'peaking', gain: { value: 0 } });
    expect(filters[3]).toMatchObject({ type: 'lowpass', frequency: { value: 1400 } });

    capture.stop();
  });

  it('tightens YIN threshold when centerExtract is enabled and side RMS dominates', async () => {
    const sampleRate = 48000;
    const fftSize = 4096;
    // Noisy A4 wave whose CMNDF min sits between ~0.18 and ~0.28 so tightening by 0.10 suppresses it
    const noisyMid = addDeterministicNoise(createSineWave(440, sampleRate, fftSize, 0.2), 0.12);
    const loudSide = createSineWave(220, sampleRate, fftSize, 0.5);
    const quietSide = new Float32Array(fftSize);
    let sideSignal = loudSide;

    let tick: (() => void) | null = null;
    const analysers: Array<{ fftSize: number; getFloatTimeDomainData: ReturnType<typeof vi.fn> }> = [];
    const destination = { kind: 'destination' };
    const source = { connect: vi.fn() };
    const stream = { getTracks: () => [{ stop: vi.fn() }] } as unknown as MediaStream;

    class MockStereoAudioContext {
      sampleRate = sampleRate;
      destination = destination;
      createMediaStreamSource = vi.fn(() => source);
      createAnalyser = vi.fn(() => {
        const isSide = analysers.length === 1;
        const node = {
          fftSize: 0,
          getFloatTimeDomainData: vi.fn((out: Float32Array) => {
            out.set(isSide ? sideSignal : noisyMid);
          }),
        };
        analysers.push(node);
        return node;
      });
      createChannelSplitter = vi.fn(() => ({ connect: vi.fn() }));
      createGain = vi.fn(() => ({ gain: { value: 0 }, connect: vi.fn() }));
      close = vi.fn().mockResolvedValue(undefined);
    }

    vi.stubGlobal('AudioContext', MockStereoAudioContext);
    vi.stubGlobal('window', {
      setInterval: vi.fn((fn: () => void) => {
        tick = fn;
        return 1;
      }),
      clearInterval: vi.fn(),
    });

    const onPitch = vi.fn();
    const capture = new TabAudioCapture();
    capture.updateProfile({ ...getPresetProfile('pop-cover'), yinThreshold: 0.28, sustainYinThreshold: 0.28 });
    await capture.startWithStream(stream, { onPitch }, { passthroughToDestination: false });
    expect(analysers).toHaveLength(2);
    expect(tick).not.toBeNull();

    // First verify noisyMid is detectable when side energy is quiet (mono / vocal-centered)
    sideSignal = quietSide;
    tick!();
    tick!();
    const baselinePitch = onPitch.mock.calls.at(-1)?.[0];
    expect(baselinePitch).not.toBeNull();

    // Now simulate dominant stereo accompaniment (sideRms > midRms * 1.15)
    sideSignal = loudSide;
    onPitch.mockClear();
    tick!();
    expect(onPitch.mock.calls[0][0]).toBeNull();

    // Disabling centerExtract allows detection even with loud side energy
    capture.updateProfile({ ...getPresetProfile('pop-cover'), centerExtract: false, yinThreshold: 0.28, sustainYinThreshold: 0.28 });
    onPitch.mockClear();
    tick!();
    tick!();
    expect(onPitch.mock.calls.at(-1)?.[0]).not.toBeNull();

    capture.stop();
  });
});

describe('filter-profile presets and sanitization', () => {
  it('defines all 5 presets with pop-cover as default', () => {
    expect(DEFAULT_FILTER_PROFILE.preset).toBe('pop-cover');
    expect(Object.keys(FILTER_PRESETS)).toEqual([
      'pop-cover',
      'acoustic-cover',
      'vocal-male',
      'vocal-female',
      'instrument-solo',
    ]);
    expect(FILTER_PRESETS['pop-cover']).toMatchObject({
      centerExtract: true,
      steepHighPass: true,
      highPassHz: 120,
      lowPassHz: 1200,
      midCutDb: -3,
      midCutHz: 260,
      yinThreshold: 0.28,
      sustainYinThreshold: 0.38,
      rmsThreshold: 0.005,
      sustainRmsThreshold: 0.0025,
      minClarity: 0.52,
      maxMissedFrames: 2,
    });
    expect(FILTER_PRESETS['instrument-solo']).toMatchObject({
      centerExtract: false,
      highPassHz: 65,
      lowPassHz: 1800,
      rmsThreshold: 0.003,
      sustainRmsThreshold: 0.0015,
    });
  });

  it('clamps out-of-range values and falls back cleanly on invalid input', () => {
    expect(sanitizeFilterProfile(null)).toEqual(DEFAULT_FILTER_PROFILE);
    expect(sanitizeFilterProfile({ preset: 'unknown' })).toEqual(DEFAULT_FILTER_PROFILE);

    const clamped = sanitizeFilterProfile({
      preset: 'custom',
      highPassHz: 999,
      lowPassHz: 100,
      midCutDb: 12,
      midCutHz: Number.NaN,
      yinThreshold: 0.9,
      sustainYinThreshold: 0.1,
      rmsThreshold: 0.001,
      sustainRmsThreshold: 0.02,
      minClarity: 0.01,
      maxMissedFrames: 99.6,
      centerExtract: 'yes',
    });

    expect(clamped.preset).toBe('custom');
    expect(clamped.highPassHz).toBe(400);
    expect(clamped.lowPassHz).toBeGreaterThanOrEqual(clamped.highPassHz + 100);
    expect(clamped.midCutDb).toBe(0);
    expect(clamped.midCutHz).toBe(260);
    expect(clamped.yinThreshold).toBe(0.45);
    expect(clamped.sustainYinThreshold).toBeGreaterThanOrEqual(clamped.yinThreshold);
    expect(clamped.sustainRmsThreshold).toBeLessThanOrEqual(clamped.rmsThreshold);
    expect(clamped.minClarity).toBe(0.3);
    expect(clamped.maxMissedFrames).toBe(6);
    expect(clamped.centerExtract).toBe(true);
  });
});

describe('sidepanel filter UI interactions', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('switches presets, flips to custom on slider input, and resets to default', async () => {
    type Listener = () => void;
    const makeEl = (initial: Record<string, unknown> = {}) => {
      const listeners = new Map<string, Listener[]>();
      return {
        value: '',
        checked: false,
        disabled: false,
        hidden: false,
        textContent: '',
        width: 340,
        height: 190,
        getBoundingClientRect: () => ({ width: 340, height: 190 }),
        classList: { add: vi.fn(), remove: vi.fn() },
        addEventListener: vi.fn((type: string, cb: Listener) => {
          const list = listeners.get(type) ?? [];
          list.push(cb);
          listeners.set(type, list);
        }),
        dispatch(type: string) {
          for (const cb of listeners.get(type) ?? []) cb();
        },
        append: vi.fn(),
        prepend: vi.fn(),
        querySelector: vi.fn(() => null),
        children: { length: 0 },
        lastElementChild: null,
        getContext: vi.fn(() => ({
          clearRect: vi.fn(),
          fillRect: vi.fn(),
          beginPath: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          stroke: vi.fn(),
          arc: vi.fn(),
          fill: vi.fn(),
          fillText: vi.fn(),
          setLineDash: vi.fn(),
          save: vi.fn(),
          restore: vi.fn(),
          scale: vi.fn(),
          closePath: vi.fn(),
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          font: '',
          textAlign: 'left',
          textBaseline: 'alphabetic',
        })),
        ...initial,
      };
    };

    const elements = new Map<string, ReturnType<typeof makeEl>>([
      ['status-badge', makeEl()],
      ['btn-toggle', makeEl()],
      ['btn-clear', makeEl()],
      ['btn-export', makeEl()],
      ['error-banner', makeEl()],
      ['preset-select', makeEl()],
      ['range-hp', makeEl()],
      ['range-lp', makeEl()],
      ['range-midcut', makeEl()],
      ['range-yin', makeEl()],
      ['chk-steep-hp', makeEl()],
      ['chk-center', makeEl()],
      ['btn-reset-filter', makeEl()],
      ['val-hp', makeEl()],
      ['val-lp', makeEl()],
      ['val-midcut', makeEl()],
      ['val-yin', makeEl()],
      ['current-note', makeEl()],
      ['current-freq', makeEl()],
      ['current-cents', makeEl()],
      ['stat-max-note', makeEl()],
      ['stat-max-freq', makeEl()],
      ['stat-min-note', makeEl()],
      ['stat-min-freq', makeEl()],
      ['stat-count', makeEl()],
      ['timeline-list', makeEl()],
      ['pitch-chart', makeEl()],
    ]);

    const sendMessage = vi.fn().mockResolvedValue({
      session: { tabId: 42, isCapturing: false, startedAt: null, entries: [], stats: emptyStats() },
      canTabCapture: true,
      filterProfile: getPresetProfile('acoustic-cover'),
    });

    vi.stubGlobal('document', {
      getElementById: (id: string) => elements.get(id) ?? makeEl(),
      createElement: () => makeEl(),
      createDocumentFragment: () => ({ append: vi.fn() }),
    });
    vi.stubGlobal('window', { location: { search: '' } });
    vi.stubGlobal('chrome', {
      runtime: {
        id: 'test-ext-id',
        sendMessage,
        onMessage: { addListener: vi.fn() },
      },
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 42, url: 'https://example.com' }]),
        get: vi.fn().mockResolvedValue({ id: 42, url: 'https://example.com' }),
        onActivated: { addListener: vi.fn() },
        onUpdated: { addListener: vi.fn() },
      },
    });

    await import('../src/ui/sidepanel');
    await Promise.resolve();
    await Promise.resolve();

    const presetSelect = elements.get('preset-select')!;
    const rangeHp = elements.get('range-hp')!;
    const valHp = elements.get('val-hp')!;
    const btnReset = elements.get('btn-reset-filter')!;

    // Loaded persisted preset from GET_STATE
    expect(presetSelect.value).toBe('acoustic-cover');
    expect(valHp.textContent).toBe('100 Hz');

    // Switch preset to vocal-male
    presetSelect.value = 'vocal-male';
    presetSelect.dispatch('change');
    expect(rangeHp.value).toBe('75');
    expect(sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'SET_FILTER_PROFILE',
        profile: expect.objectContaining({ preset: 'vocal-male', highPassHz: 75 }),
      }),
    );

    // Adjust HP slider -> automatically switches to custom and hot-applies
    rangeHp.value = '160';
    rangeHp.dispatch('input');
    expect(presetSelect.value).toBe('custom');
    expect(valHp.textContent).toBe('160 Hz');
    expect(sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'SET_FILTER_PROFILE',
        profile: expect.objectContaining({ preset: 'custom', highPassHz: 160 }),
      }),
    );

    // Reset button restores default pop-cover preset
    btnReset.dispatch('click');
    expect(presetSelect.value).toBe('pop-cover');
    expect(valHp.textContent).toBe('120 Hz');
    expect(sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'SET_FILTER_PROFILE',
        profile: expect.objectContaining({ preset: 'pop-cover', highPassHz: 120 }),
      }),
    );
  });
});
