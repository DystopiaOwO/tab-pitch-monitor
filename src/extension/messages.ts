import type { AudioFilterProfile } from '../core/filter-profile';
import type { PitchDetectionResult, PitchLogEntry, PitchStats, TabPitchSession } from '../core/types';

export const UNCAPTURABLE_TAB_MESSAGE = 'Chrome 內建頁面無法擷取聲音，請切換到有聲音的一般網頁分頁';
export const TAB_NOT_INVOKED_MESSAGE =
  '目前分頁尚未授權，請點擊右上角擴充功能圖示或使用畫面分享視窗授權音訊擷取';

const UNCAPTURABLE_URL_PREFIXES = [
  'chrome://',
  'edge://',
  'about:',
  'chrome-extension://',
  'https://chromewebstore.google.com',
  'https://chrome.google.com/webstore',
];

export function isCapturableTabUrl(url?: string): boolean {
  if (!url) return true;
  const lower = url.toLowerCase();
  return !UNCAPTURABLE_URL_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export type ExtensionMessage =
  | { type: 'START_CAPTURE'; tabId: number }
  | { type: 'START_EXTERNAL_CAPTURE'; tabId: number }
  | { type: 'STOP_CAPTURE'; tabId: number }
  | { type: 'CLEAR_LOG'; tabId: number }
  | { type: 'GET_STATE'; tabId: number }
  | { type: 'SET_FILTER_PROFILE'; profile: AudioFilterProfile }
  | { type: 'OFFSCREEN_START'; tabId: number; streamId: string; filterProfile?: AudioFilterProfile }
  | { type: 'OFFSCREEN_SET_FILTER_PROFILE'; profile: AudioFilterProfile }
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
  | { type: 'STATE_SYNC'; session: TabPitchSession; canTabCapture: boolean; filterProfile: AudioFilterProfile }
  | { type: 'CAPTURE_ERROR'; tabId: number; error: string };
