import type { PitchDetectionResult } from './types';

export interface StabilizerOptions {
  minConsecutive?: number;
  maxSemitoneJump?: number;
  minClarity?: number;
}

/**
 * Short-time pitch stabilizer to filter single-frame noise spikes.
 */
export class PitchStabilizer {
  private readonly minConsecutive: number;
  private readonly maxSemitoneJump: number;
  private readonly minClarity: number;
  private candidateMidi: number | null = null;
  private streak = 0;

  constructor(options: StabilizerOptions = {}) {
    this.minConsecutive = options.minConsecutive ?? 2;
    this.maxSemitoneJump = options.maxSemitoneJump ?? 1;
    this.minClarity = options.minClarity ?? 0.7;
  }

  push(result: PitchDetectionResult | null): PitchDetectionResult | null {
    if (!result || result.clarity < this.minClarity) {
      this.candidateMidi = null;
      this.streak = 0;
      return null;
    }

    if (
      this.candidateMidi !== null &&
      Math.abs(result.midi - this.candidateMidi) <= this.maxSemitoneJump
    ) {
      this.streak++;
    } else {
      this.candidateMidi = result.midi;
      this.streak = 1;
    }

    return this.streak >= this.minConsecutive ? result : null;
  }

  reset(): void {
    this.candidateMidi = null;
    this.streak = 0;
  }
}
