import type { PitchDetectionResult, PitchLogEntry, PitchStats, TabPitchSession } from '../core/types';

export type ExtensionMessage =
  | { type: 'START_CAPTURE'; tabId: number }
  | { type: 'STOP_CAPTURE'; tabId: number }
  | { type: 'CLEAR_LOG'; tabId: number }
  | { type: 'GET_STATE'; tabId: number }
  | { type: 'OFFSCREEN_START'; tabId: number; streamId: string }
  | { type: 'OFFSCREEN_STOP' }
  | { type: 'OFFSCREEN_PITCH'; tabId: number; pitch: PitchDetectionResult | null; timestamp: number }
  | { type: 'OFFSCREEN_ERROR'; tabId: number; error: string }
  | {
      type: 'PITCH_UPDATE';
      tabId: number;
      pitch: PitchDetectionResult | null;
      entry: PitchLogEntry | null;
      stats: PitchStats;
    }
  | { type: 'STATE_SYNC'; session: TabPitchSession }
  | { type: 'CAPTURE_ERROR'; tabId: number; error: string };
