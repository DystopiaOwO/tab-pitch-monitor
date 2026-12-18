import { PitchStabilizer } from '../core/stabilizer';
import type { PitchDetectionResult } from '../core/types';
import { detectPitchYin } from '../core/yin';

export interface TabAudioCaptureCallbacks {
  onPitch: (pitch: PitchDetectionResult | null, timestamp: number) => void;
  onError?: (error: Error) => void;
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
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false,
      });

      this.audioContext = new AudioContext();
      const source = this.audioContext.createMediaStreamSource(this.stream);
      const analyser = this.audioContext.createAnalyser();
      analyser.fftSize = 4096;

      // Connect both to analyser and back to destination so tab audio stays audible.
      source.connect(analyser);
      source.connect(this.audioContext.destination);

      const buffer = new Float32Array(analyser.fftSize);
      const sampleRate = this.audioContext.sampleRate;

      this.timerId = window.setInterval(() => {
        analyser.getFloatTimeDomainData(buffer);
        const raw = detectPitchYin(buffer, sampleRate);
        const stabilized = this.stabilizer.push(raw);
        callbacks.onPitch(stabilized, Date.now());
      }, 50);
    } catch (err) {
      this.stop();
      callbacks.onError?.(err instanceof Error ? err : new Error(String(err)));
    }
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
