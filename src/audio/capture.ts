import { PitchStabilizer } from '../core/stabilizer';
import type { PitchDetectionResult } from '../core/types';
import { detectPitchYin } from '../core/yin';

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

export class TabAudioCapture {
  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private timerId: number | null = null;
  private readonly stabilizer = new PitchStabilizer();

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
    const source = this.audioContext.createMediaStreamSource(stream);
    const analyser = this.audioContext.createAnalyser();
    analyser.fftSize = 4096;

    if (typeof this.audioContext.createBiquadFilter === 'function') {
      const highPass = this.audioContext.createBiquadFilter();
      highPass.type = 'highpass';
      highPass.frequency.value = 90;
      highPass.Q.value = 0.707;

      const lowPass = this.audioContext.createBiquadFilter();
      lowPass.type = 'lowpass';
      lowPass.frequency.value = 1300;
      lowPass.Q.value = 0.707;

      source.connect(highPass);
      highPass.connect(lowPass);
      lowPass.connect(analyser);
    } else {
      source.connect(analyser);
    }

    if (passthroughToDestination) {
      // Keep tabCapture audio audible; skip for getDisplayMedia to avoid echo.
      source.connect(this.audioContext.destination);
    }

    const buffer = new Float32Array(analyser.fftSize);
    const sampleRate = this.audioContext.sampleRate;

    this.timerId = window.setInterval(() => {
      analyser.getFloatTimeDomainData(buffer);
      const raw = detectPitchYin(buffer, sampleRate, {
        isSustaining: this.stabilizer.isTracking,
        previousFreq: this.stabilizer.lastFrequency ?? undefined,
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
