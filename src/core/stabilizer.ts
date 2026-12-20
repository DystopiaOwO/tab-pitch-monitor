import type { PitchDetectionResult } from './types';

export interface StabilizerOptions {
  minConsecutive?: number;
  maxSemitoneJump?: number;
  minClarity?: number;
  maxMissedFrames?: number;
}

const LARGE_JUMP_SEMITONES = 10;

/**
 * Short-time pitch stabilizer to filter single-frame noise spikes.
 */
export class PitchStabilizer {
  private minConsecutive: number;
  private maxSemitoneJump: number;
  private minClarity: number;
  private maxMissedFrames: number;
  private candidateMidi: number | null = null;
  private streak = 0;
  private missedFrames = 0;
  private pendingJumpMidi: number | null = null;
  private pendingJumpStreak = 0;

  constructor(options: StabilizerOptions = {}) {
    this.minConsecutive = options.minConsecutive ?? 2;
    this.maxSemitoneJump = options.maxSemitoneJump ?? 2;
    this.minClarity = options.minClarity ?? 0.55;
    this.maxMissedFrames = options.maxMissedFrames ?? 2;
  }

  get isTracking(): boolean {
    return this.candidateMidi !== null && this.streak >= this.minConsecutive;
  }

  updateOptions(options: Partial<StabilizerOptions>): void {
    if (options.minConsecutive !== undefined) this.minConsecutive = options.minConsecutive;
    if (options.maxSemitoneJump !== undefined) this.maxSemitoneJump = options.maxSemitoneJump;
    if (options.minClarity !== undefined) this.minClarity = options.minClarity;
    if (options.maxMissedFrames !== undefined) this.maxMissedFrames = options.maxMissedFrames;
  }

  push(result: PitchDetectionResult | null): PitchDetectionResult | null {
    if (!result || result.clarity < this.minClarity) {
      if (this.candidateMidi !== null && this.missedFrames < this.maxMissedFrames) {
        this.missedFrames++;
        this.pendingJumpMidi = null;
        this.pendingJumpStreak = 0;
        return null;
      }
      this.reset();
      return null;
    }

    this.missedFrames = 0;

    if (this.candidateMidi === null) {
      this.candidateMidi = result.midi;
      this.streak = 1;
      this.pendingJumpMidi = null;
      this.pendingJumpStreak = 0;
      return this.streak >= this.minConsecutive ? result : null;
    }

    const jump = Math.abs(result.midi - this.candidateMidi);
    if (jump <= this.maxSemitoneJump) {
      this.candidateMidi = result.midi;
      this.streak++;
      this.pendingJumpMidi = null;
      this.pendingJumpStreak = 0;
      return this.streak >= this.minConsecutive ? result : null;
    }

    if (jump >= LARGE_JUMP_SEMITONES) {
      if (
        this.pendingJumpMidi !== null &&
        Math.abs(result.midi - this.pendingJumpMidi) <= this.maxSemitoneJump
      ) {
        this.pendingJumpStreak++;
        this.pendingJumpMidi = result.midi;
        if (this.pendingJumpStreak >= 2) {
          this.candidateMidi = result.midi;
          this.streak = this.pendingJumpStreak;
          this.pendingJumpMidi = null;
          this.pendingJumpStreak = 0;
          return this.streak >= this.minConsecutive ? result : null;
        }
        return null;
      }
      this.pendingJumpMidi = result.midi;
      this.pendingJumpStreak = 1;
      return null;
    }

    this.pendingJumpMidi = null;
    this.pendingJumpStreak = 0;
    this.candidateMidi = result.midi;
    this.streak = 1;
    return this.streak >= this.minConsecutive ? result : null;
  }

  reset(): void {
    this.candidateMidi = null;
    this.streak = 0;
    this.missedFrames = 0;
    this.pendingJumpMidi = null;
    this.pendingJumpStreak = 0;
  }
}
