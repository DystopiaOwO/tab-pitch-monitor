import { TabAudioCapture } from '../audio/capture';
import type { ExtensionMessage } from './messages';

const capture = new TabAudioCapture();
let activeTabId: number | null = null;

chrome.runtime.onMessage.addListener((message: ExtensionMessage) => {
  if (message.type === 'OFFSCREEN_START') {
    activeTabId = message.tabId;
    if (message.filterProfile) {
      capture.updateProfile(message.filterProfile);
    }
    void capture.start(message.streamId, {
      onPitch: (pitch, timestamp) => {
        if (activeTabId === null) return;
        void chrome.runtime
          .sendMessage({
            type: 'OFFSCREEN_PITCH',
            tabId: activeTabId,
            pitch,
            timestamp,
          } satisfies ExtensionMessage)
          .catch(() => {
            // Side panel or service worker may be temporarily unavailable.
          });
      },
      onError: (err) => {
        if (activeTabId === null) return;
        void chrome.runtime
          .sendMessage({
            type: 'OFFSCREEN_ERROR',
            tabId: activeTabId,
            error: err.message,
          } satisfies ExtensionMessage)
          .catch(() => {});
      },
    });
  } else if (message.type === 'OFFSCREEN_SET_FILTER_PROFILE') {
    capture.updateProfile(message.profile);
  } else if (message.type === 'OFFSCREEN_STOP') {
    activeTabId = null;
    capture.stop();
  }
});
