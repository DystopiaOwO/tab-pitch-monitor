export interface PitchDetectionResult {
  frequency: number;
  note: string;
  midi: number;
  cents: number;
  clarity: number;
  rms: number;
}

export interface PitchLogEntry {
  timestamp: number;
  elapsedSec: number;
  note: string;
  midi: number;
  frequencyHz: number;
  cents: number;
}

export interface PitchStats {
  count: number;
  minEntry: PitchLogEntry | null;
  maxEntry: PitchLogEntry | null;
}

export interface TabPitchSession {
  tabId: number;
  isCapturing: boolean;
  startedAt: number | null;
  entries: PitchLogEntry[];
  stats: PitchStats;
}
