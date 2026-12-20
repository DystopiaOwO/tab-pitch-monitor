import {
  FILTER_PROFILE_STORAGE_KEY,
  sanitizeFilterProfile,
  type AudioFilterProfile,
} from '../core/filter-profile';
import { createEmptySession, emptyStats, updateStatsWithEntry } from '../core/session';
import type { PitchLogEntry, TabPitchSession } from '../core/types';
import {
  isCapturableTabUrl,
  TAB_NOT_INVOKED_MESSAGE,
  UNCAPTURABLE_TAB_MESSAGE,
  type ExtensionMessage,
} from './messages';

const MAX_LOG_ENTRIES = 5000;
const LOG_MIN_INTERVAL_MS = 100;

const sessions = new Map<number, TabPitchSession>();
const lastLoggedAt = new Map<number, number>();
const invokedTabIds = new Set<number>();
let cachedFilterProfile: AudioFilterProfile | null = null;
let capturingTabId: number | null = null;
let capturingMode: 'offscreen' | 'external' | null = null;

async function getFilterProfile(): Promise<AudioFilterProfile> {
  if (cachedFilterProfile) {
    return cachedFilterProfile;
  }
  const stored = await chrome.storage.local.get(FILTER_PROFILE_STORAGE_KEY);
  cachedFilterProfile = sanitizeFilterProfile(stored[FILTER_PROFILE_STORAGE_KEY]);
  return cachedFilterProfile;
}

async function setFilterProfile(raw: unknown): Promise<AudioFilterProfile> {
  const profile = sanitizeFilterProfile(raw);
  cachedFilterProfile = profile;
  await chrome.storage.local.set({ [FILTER_PROFILE_STORAGE_KEY]: profile });
  if (capturingMode === 'offscreen') {
    broadcast({ type: 'OFFSCREEN_SET_FILTER_PROFILE', profile });
  }
  return profile;
}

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

async function broadcastState(session: TabPitchSession): Promise<void> {
  const filterProfile = await getFilterProfile();
  broadcast({
    type: 'STATE_SYNC',
    session,
    canTabCapture: invokedTabIds.has(session.tabId),
    filterProfile,
  });
}

async function stopCapture(tabId: number): Promise<void> {
  if (capturingTabId === tabId) {
    const mode = capturingMode;
    capturingTabId = null;
    capturingMode = null;
    if (mode === 'offscreen') {
      broadcast({ type: 'OFFSCREEN_STOP' });
    }
  }
  const session = await getSession(tabId);
  if (session.isCapturing) {
    session.isCapturing = false;
    await persistSession(session);
    await broadcastState(session);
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
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!isCapturableTabUrl(tab?.url)) {
    broadcast({ type: 'CAPTURE_ERROR', tabId, error: UNCAPTURABLE_TAB_MESSAGE });
    return;
  }

  if (capturingTabId !== null && capturingTabId !== tabId) {
    await stopCapture(capturingTabId);
  }

  try {
    await ensureOffscreenDocument();
    const streamId = await getTabMediaStreamId(tabId);
    const filterProfile = await getFilterProfile();
    const session = await getSession(tabId);
    session.isCapturing = true;
    session.startedAt ??= Date.now();
    capturingTabId = tabId;
    capturingMode = 'offscreen';
    await persistSession(session);

    broadcast({ type: 'OFFSCREEN_START', tabId, streamId, filterProfile });
    await broadcastState(session);
  } catch (err) {
    capturingTabId = null;
    capturingMode = null;
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('not been invoked')) {
      invokedTabIds.delete(tabId);
      const session = await getSession(tabId);
      await broadcastState(session);
      broadcast({ type: 'CAPTURE_ERROR', tabId, error: TAB_NOT_INVOKED_MESSAGE });
      return;
    }
    broadcast({ type: 'CAPTURE_ERROR', tabId, error: message });
  }
}

async function startExternalCapture(tabId: number): Promise<void> {
  if (capturingTabId !== null && capturingTabId !== tabId) {
    await stopCapture(capturingTabId);
  } else if (capturingTabId === tabId && capturingMode === 'offscreen') {
    broadcast({ type: 'OFFSCREEN_STOP' });
  }

  const session = await getSession(tabId);
  session.isCapturing = true;
  session.startedAt ??= Date.now();
  capturingTabId = tabId;
  capturingMode = 'external';
  await persistSession(session);
  await broadcastState(session);
}

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});

chrome.action.onClicked.addListener((tab) => {
  if (tab.id !== undefined) {
    const tabId = tab.id;
    invokedTabIds.add(tabId);
    void getSession(tabId).then((session) => broadcastState(session));
  }
  // Call synchronously inside onClicked to preserve the user gesture and activeTab grant.
  void chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (capturingTabId === tabId) {
    const mode = capturingMode;
    capturingTabId = null;
    capturingMode = null;
    if (mode === 'offscreen') {
      broadcast({ type: 'OFFSCREEN_STOP' });
    }
  }
  invokedTabIds.delete(tabId);
  sessions.delete(tabId);
  lastLoggedAt.delete(tabId);
  void chrome.storage.session.remove(storageKey(tabId));
});

chrome.runtime.onMessage.addListener((message: ExtensionMessage, _sender, sendResponse) => {
  if (message.type === 'START_CAPTURE') {
    void startCapture(message.tabId).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'START_EXTERNAL_CAPTURE') {
    void startExternalCapture(message.tabId).then(() => sendResponse({ ok: true }));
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
      await broadcastState(session);
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message.type === 'SET_FILTER_PROFILE') {
    void setFilterProfile(message.profile).then((filterProfile) => {
      sendResponse({ ok: true, filterProfile });
    });
    return true;
  }

  if (message.type === 'GET_STATE') {
    void Promise.all([getSession(message.tabId), getFilterProfile()]).then(
      ([session, filterProfile]) => {
        sendResponse({
          session,
          canTabCapture: invokedTabIds.has(message.tabId),
          filterProfile,
        });
      },
    );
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
