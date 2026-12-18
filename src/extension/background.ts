import { createEmptySession, emptyStats, updateStatsWithEntry } from '../core/session';
import type { PitchLogEntry, TabPitchSession } from '../core/types';
import type { ExtensionMessage } from './messages';

const MAX_LOG_ENTRIES = 5000;
const LOG_MIN_INTERVAL_MS = 100;

const sessions = new Map<number, TabPitchSession>();
const lastLoggedAt = new Map<number, number>();
let capturingTabId: number | null = null;

function storageKey(tabId: number): string {
  return `pitch_session_${tabId}`;
}

async function getSession(tabId: number): Promise<TabPitchSession> {
  const cached = sessions.get(tabId);
  if (cached) {
    return cached;
  }

  const key = storageKey(tabId);
  const stored = await chrome.storage.session.get(key);
  const session = (stored[key] as TabPitchSession | undefined) ?? createEmptySession(tabId);
  sessions.set(tabId, session);
  return session;
}

async function persistSession(session: TabPitchSession): Promise<void> {
  sessions.set(session.tabId, session);
  await chrome.storage.session.set({ [storageKey(session.tabId)]: session });
}

function broadcast(message: ExtensionMessage): void {
  void chrome.runtime.sendMessage(message).catch(() => {
    // Ignore when no UI listener is attached.
  });
}

async function ensureOffscreenDocument(): Promise<void> {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
  });
  if (contexts.length > 0) {
    return;
  }

  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: [chrome.offscreen.Reason.USER_MEDIA],
    justification: 'Capture and analyze tab audio pitch in real time.',
  });
}

async function stopCapture(tabId: number): Promise<void> {
  if (capturingTabId === tabId) {
    capturingTabId = null;
    broadcast({ type: 'OFFSCREEN_STOP' });
  }
  const session = await getSession(tabId);
  if (session.isCapturing) {
    session.isCapturing = false;
    await persistSession(session);
    broadcast({ type: 'STATE_SYNC', session });
  }
}

function getTabMediaStreamId(tabId: number): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(streamId);
    });
  });
}

async function startCapture(tabId: number): Promise<void> {
  if (capturingTabId !== null && capturingTabId !== tabId) {
    await stopCapture(capturingTabId);
  }

  try {
    await ensureOffscreenDocument();
    const streamId = await getTabMediaStreamId(tabId);
    const session = await getSession(tabId);
    session.isCapturing = true;
    session.startedAt ??= Date.now();
    capturingTabId = tabId;
    await persistSession(session);

    broadcast({ type: 'OFFSCREEN_START', tabId, streamId });
    broadcast({ type: 'STATE_SYNC', session });
  } catch (err) {
    capturingTabId = null;
    const message = err instanceof Error ? err.message : String(err);
    broadcast({ type: 'CAPTURE_ERROR', tabId, error: message });
  }
}

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (capturingTabId === tabId) {
    capturingTabId = null;
    broadcast({ type: 'OFFSCREEN_STOP' });
  }
  sessions.delete(tabId);
  lastLoggedAt.delete(tabId);
  void chrome.storage.session.remove(storageKey(tabId));
});

chrome.runtime.onMessage.addListener((message: ExtensionMessage, _sender, sendResponse) => {
  if (message.type === 'START_CAPTURE') {
    void startCapture(message.tabId).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'STOP_CAPTURE') {
    void stopCapture(message.tabId).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'CLEAR_LOG') {
    void getSession(message.tabId).then(async (session) => {
      session.entries = [];
      session.stats = emptyStats();
      session.startedAt = session.isCapturing ? Date.now() : null;
      lastLoggedAt.delete(message.tabId);
      await persistSession(session);
      broadcast({ type: 'STATE_SYNC', session });
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message.type === 'GET_STATE') {
    void getSession(message.tabId).then((session) => {
      sendResponse({ session });
    });
    return true;
  }

  if (message.type === 'OFFSCREEN_PITCH') {
    void getSession(message.tabId).then(async (session) => {
      let newEntry: PitchLogEntry | null = null;
      if (message.pitch && session.isCapturing) {
        const prev = lastLoggedAt.get(message.tabId) ?? 0;
        if (message.timestamp - prev >= LOG_MIN_INTERVAL_MS) {
          const baseTime = session.startedAt ?? message.timestamp;
          newEntry = {
            timestamp: message.timestamp,
            elapsedSec: Math.max(0, (message.timestamp - baseTime) / 1000),
            note: message.pitch.note,
            midi: message.pitch.midi,
            frequencyHz: message.pitch.frequency,
            cents: message.pitch.cents,
          };
          lastLoggedAt.set(message.tabId, message.timestamp);
          session.entries.push(newEntry);
          if (session.entries.length > MAX_LOG_ENTRIES) {
            session.entries.shift();
          }
          session.stats = updateStatsWithEntry(session.stats, newEntry);
          await persistSession(session);
        }
      }

      broadcast({
        type: 'PITCH_UPDATE',
        tabId: message.tabId,
        pitch: message.pitch,
        entry: newEntry,
        stats: session.stats,
      });
    });
    return false;
  }

  if (message.type === 'OFFSCREEN_ERROR') {
    void stopCapture(message.tabId).then(() => {
      broadcast({ type: 'CAPTURE_ERROR', tabId: message.tabId, error: message.error });
    });
    return false;
  }

  return false;
});
