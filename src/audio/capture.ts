import {
  DEFAULT_PRESET_ID,
  getPresetProfile,
  sanitizeFilterProfile,
  type AudioFilterProfile,
} from '../core/filter-profile';
import { PitchStabilizer } from '../core/stabilizer';
import type { PitchDetectionResult } from '../core/types';
import { computeRms, detectPitchYin } from '../core/yin';

export interface TabAudioCaptureCallbacks {
  onPitch: (pitch: PitchDetectionResult | null, timestamp: number) => void;
  onError?: (error: Error) => void;
}

export interface TabAudioCaptureOptions {
  passthroughToDestination?: boolean;
}

interface TabMediaTrackConstraints extends MediaTrackConstraints {
  mandatory: {
    chromeMediaSource: 'tab';
    chromeMediaSourceId: string;
  };
}

const SIDE_DOMINANCE_RATIO = 1.15;
const SIDE_THRESHOLD_PENALTY = 0.1;
const MIN_EFFECTIVE_YIN_THRESHOLD = 0.08;
const BUTTERWORTH_Q = 0.707;
const MID_CUT_Q = 1.2;

export class TabAudioCapture {
  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private timerId: number | null = null;
  private profile: AudioFilterProfile = getPresetProfile(DEFAULT_PRESET_ID);
  private readonly stabilizer = new PitchStabilizer({
    minClarity: this.profile.minClarity,
    maxMissedFrames: this.profile.maxMissedFrames,
  });
  private highPass1: BiquadFilterNode | null = null;
  private highPass2: BiquadFilterNode | null = null;
  private midCutFilter: BiquadFilterNode | null = null;
  private lowPassFilter: BiquadFilterNode | null = null;

  updateProfile(profile: AudioFilterProfile): void {
    this.profile = sanitizeFilterProfile(profile);
    this.applyFilterParams();
    this.stabilizer.updateOptions({
      minClarity: this.profile.minClarity,
      maxMissedFrames: this.profile.maxMissedFrames,
    });
  }

  private applyFilterParams(): void {
    if (this.highPass1) {
      this.highPass1.type = 'highpass';
      this.highPass1.frequency.value = this.profile.highPassHz;
      this.highPass1.Q.value = BUTTERWORTH_Q;
    }
    if (this.highPass2) {
      this.highPass2.type = this.profile.steepHighPass ? 'highpass' : 'allpass';
      this.highPass2.frequency.value = this.profile.highPassHz;
      this.highPass2.Q.value = BUTTERWORTH_Q;
    }
    if (this.midCutFilter) {
      this.midCutFilter.type = 'peaking';
      this.midCutFilter.frequency.value = this.profile.midCutHz;
      this.midCutFilter.Q.value = MID_CUT_Q;
      this.midCutFilter.gain.value = this.profile.midCutDb;
    }
    if (this.lowPassFilter) {
      this.lowPassFilter.type = 'lowpass';
      this.lowPassFilter.frequency.value = this.profile.lowPassHz;
      this.lowPassFilter.Q.value = BUTTERWORTH_Q;
    }
  }

  async start(streamId: string, callbacks: TabAudioCaptureCallbacks): Promise<void> {
    this.stop();

    const audioConstraints: TabMediaTrackConstraints = {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId,
      },
    };

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false,
      });
      this.attachStream(stream, callbacks, true);
    } catch (err) {
      this.stop();
      callbacks.onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }

  async startWithStream(
    stream: MediaStream,
    callbacks: TabAudioCaptureCallbacks,
    options?: TabAudioCaptureOptions,
  ): Promise<void> {
    this.stop();
    try {
      this.attachStream(stream, callbacks, options?.passthroughToDestination ?? true);
    } catch (err) {
      this.stop();
      callbacks.onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private attachStream(
    stream: MediaStream,
    callbacks: TabAudioCaptureCallbacks,
    passthroughToDestination: boolean,
  ): void {
    this.stream = stream;
    this.audioContext = new AudioContext();
    const ctx = this.audioContext;
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;

    if (typeof ctx.createBiquadFilter === 'function') {
      this.highPass1 = ctx.createBiquadFilter();
      this.highPass2 = ctx.createBiquadFilter();
      this.midCutFilter = ctx.createBiquadFilter();
      this.lowPassFilter = ctx.createBiquadFilter();
      this.applyFilterParams();

      source.connect(this.highPass1);
      this.highPass1.connect(this.highPass2);
      this.highPass2.connect(this.midCutFilter);
      this.midCutFilter.connect(this.lowPassFilter);
      this.lowPassFilter.connect(analyser);
    } else {
      source.connect(analyser);
    }

    let sideAnalyser: AnalyserNode | null = null;
    let sideBuffer: Float32Array<ArrayBuffer> | null = null;
    if (typeof ctx.createChannelSplitter === 'function' && typeof ctx.createGain === 'function') {
      const splitter = ctx.createChannelSplitter(2);
      const gainL = ctx.createGain();
      const gainR = ctx.createGain();
      gainL.gain.value = 0.5;
      gainR.gain.value = -0.5;
      sideAnalyser = ctx.createAnalyser();
      sideAnalyser.fftSize = 4096;
      sideBuffer = new Float32Array(sideAnalyser.fftSize);

      source.connect(splitter);
      splitter.connect(gainL, 0);
      splitter.connect(gainR, 1);
      gainL.connect(sideAnalyser);
      gainR.connect(sideAnalyser);
    }

    if (passthroughToDestination) {
      // Keep tabCapture audio audible; skip for getDisplayMedia to avoid echo.
      source.connect(ctx.destination);
    }

    const buffer = new Float32Array(analyser.fftSize);
    const sampleRate = ctx.sampleRate;

    this.timerId = window.setInterval(() => {
      analyser.getFloatTimeDomainData(buffer);
      const isSustaining = this.stabilizer.isTracking;
      let threshold = isSustaining ? this.profile.sustainYinThreshold : this.profile.yinThreshold;
      let sustainFallbackThreshold = this.profile.sustainYinThreshold;

      if (this.profile.centerExtract && sideAnalyser && sideBuffer) {
        sideAnalyser.getFloatTimeDomainData(sideBuffer);
        const midRms = computeRms(buffer);
        const sideRms = computeRms(sideBuffer);
        if (sideRms > midRms * SIDE_DOMINANCE_RATIO) {
          threshold = Math.max(MIN_EFFECTIVE_YIN_THRESHOLD, threshold - SIDE_THRESHOLD_PENALTY);
          sustainFallbackThreshold = Math.min(sustainFallbackThreshold, threshold);
        }
      }

      const raw = detectPitchYin(buffer, sampleRate, {
        minFreq: Math.max(40, this.profile.highPassHz * 0.7),
        maxFreq: this.profile.lowPassHz,
        threshold,
        sustainFallbackThreshold,
        rmsThreshold: isSustaining ? this.profile.sustainRmsThreshold : this.profile.rmsThreshold,
        isSustaining,
      });
      const stabilized = this.stabilizer.push(raw);
      callbacks.onPitch(stabilized, Date.now());
    }, 40);
  }

  stop(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.stabilizer.reset();
    this.highPass1 = null;
    this.highPass2 = null;
    this.midCutFilter = null;
    this.lowPassFilter = null;

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }

    if (this.audioContext) {
      void this.audioContext.close();
      this.audioContext = null;
    }
  }
}
