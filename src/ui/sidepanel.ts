import { TabAudioCapture } from '../audio/capture';
import {
  DEFAULT_PRESET_ID,
  getPresetProfile,
  isNamedFilterPreset,
  sanitizeFilterProfile,
  type AudioFilterProfile,
} from '../core/filter-profile';
import { frequencyToNoteInfo } from '../core/note';
import { createEmptySession, emptyStats, formatCsv, updateStatsWithEntry } from '../core/session';
import type { PitchDetectionResult, PitchLogEntry, PitchStats, TabPitchSession } from '../core/types';
import { isCapturableTabUrl, UNCAPTURABLE_TAB_MESSAGE, type ExtensionMessage } from '../extension/messages';
import { PitchChart } from './chart';

const statusBadge = document.getElementById('status-badge') as HTMLSpanElement;
const btnToggle = document.getElementById('btn-toggle') as HTMLButtonElement;
const btnClear = document.getElementById('btn-clear') as HTMLButtonElement;
const btnExport = document.getElementById('btn-export') as HTMLButtonElement;
const errorBanner = document.getElementById('error-banner') as HTMLDivElement;

const presetSelect = document.getElementById('preset-select') as HTMLSelectElement;
const rangeHp = document.getElementById('range-hp') as HTMLInputElement;
const rangeLp = document.getElementById('range-lp') as HTMLInputElement;
const rangeMidCut = document.getElementById('range-midcut') as HTMLInputElement;
const rangeYin = document.getElementById('range-yin') as HTMLInputElement;
const chkSteepHp = document.getElementById('chk-steep-hp') as HTMLInputElement;
const chkCenter = document.getElementById('chk-center') as HTMLInputElement;
const btnResetFilter = document.getElementById('btn-reset-filter') as HTMLButtonElement;
const valHp = document.getElementById('val-hp') as HTMLElement;
const valLp = document.getElementById('val-lp') as HTMLElement;
const valMidCut = document.getElementById('val-midcut') as HTMLElement;
const valYin = document.getElementById('val-yin') as HTMLElement;

const currentNoteEl = document.getElementById('current-note') as HTMLDivElement;
const currentFreqEl = document.getElementById('current-freq') as HTMLSpanElement;
const currentCentsEl = document.getElementById('current-cents') as HTMLSpanElement;

const statMaxNoteEl = document.getElementById('stat-max-note') as HTMLDivElement;
const statMaxFreqEl = document.getElementById('stat-max-freq') as HTMLDivElement;
const statMinNoteEl = document.getElementById('stat-min-note') as HTMLDivElement;
const statMinFreqEl = document.getElementById('stat-min-freq') as HTMLDivElement;
const statCountEl = document.getElementById('stat-count') as HTMLDivElement;

const timelineListEl = document.getElementById('timeline-list') as HTMLDivElement;
const chart = new PitchChart(document.getElementById('pitch-chart') as HTMLCanvasElement);

let currentTabId: number | null = null;
let activeTabUrl: string | undefined;
let canTabCapture = false;
let session: TabPitchSession = createEmptySession(0);
let filterProfile: AudioFilterProfile = getPresetProfile(DEFAULT_PRESET_ID);
const externalCapture = new TabAudioCapture();
let externalCaptureTabId: number | null = null;

function renderFilterControls(): void {
  presetSelect.value = filterProfile.preset;
  rangeHp.value = String(filterProfile.highPassHz);
  rangeLp.value = String(filterProfile.lowPassHz);
  rangeMidCut.value = String(filterProfile.midCutDb);
  rangeYin.value = String(filterProfile.yinThreshold);
  chkSteepHp.checked = filterProfile.steepHighPass;
  chkCenter.checked = filterProfile.centerExtract;
  valHp.textContent = `${filterProfile.highPassHz} Hz`;
  valLp.textContent = `${filterProfile.lowPassHz} Hz`;
  valMidCut.textContent = `${filterProfile.midCutDb} dB`;
  valYin.textContent = filterProfile.yinThreshold.toFixed(2);
}

function applyFilterProfile(next: AudioFilterProfile): void {
  filterProfile = sanitizeFilterProfile(next);
  renderFilterControls();
  externalCapture.updateProfile(filterProfile);
  if (isExtensionContext()) {
    void chrome.runtime
      .sendMessage({
        type: 'SET_FILTER_PROFILE',
        profile: filterProfile,
      } satisfies ExtensionMessage)
      .catch(() => {});
  }
}

function applyCustomAdjustment(): void {
  const yinThreshold = Number(rangeYin.value);
  applyFilterProfile({
    ...filterProfile,
    preset: 'custom',
    highPassHz: Number(rangeHp.value),
    lowPassHz: Number(rangeLp.value),
    midCutDb: Number(rangeMidCut.value),
    yinThreshold,
    sustainYinThreshold: Number((yinThreshold + 0.1).toFixed(2)),
    steepHighPass: chkSteepHp.checked,
    centerExtract: chkCenter.checked,
  });
}

function isExtensionContext(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id);
}

function showError(msg: string | null): void {
  if (!msg) {
    errorBanner.hidden = true;
    errorBanner.textContent = '';
    return;
  }
  errorBanner.hidden = false;
  errorBanner.textContent = msg;
}

function formatCents(cents: number): string {
  const sign = cents > 0 ? '+' : '';
  return `${sign}${cents} cents`;
}

function renderCurrentPitch(pitch: PitchDetectionResult | null): void {
  if (!pitch) {
    currentNoteEl.textContent = '--';
    currentFreqEl.textContent = '-- Hz';
    currentCentsEl.textContent = '-- cents';
    return;
  }
  currentNoteEl.textContent = pitch.note;
  currentFreqEl.textContent = `${pitch.frequency.toFixed(1)} Hz`;
  currentCentsEl.textContent = formatCents(pitch.cents);
}

function renderStats(stats: PitchStats): void {
  statCountEl.textContent = String(stats.count);
  statMaxNoteEl.textContent = stats.maxEntry ? stats.maxEntry.note : '--';
  statMaxFreqEl.textContent = stats.maxEntry ? `${stats.maxEntry.frequencyHz.toFixed(1)} Hz` : '-- Hz';
  statMinNoteEl.textContent = stats.minEntry ? stats.minEntry.note : '--';
  statMinFreqEl.textContent = stats.minEntry ? `${stats.minEntry.frequencyHz.toFixed(1)} Hz` : '-- Hz';
  btnExport.disabled = stats.count === 0;
}

function createTimelineRow(entry: PitchLogEntry): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'timeline-row';

  const timeSpan = document.createElement('span');
  timeSpan.textContent = `${entry.elapsedSec.toFixed(1)}s`;

  const noteSpan = document.createElement('span');
  noteSpan.textContent = entry.note;

  const freqSpan = document.createElement('span');
  freqSpan.textContent = `${entry.frequencyHz.toFixed(1)} Hz`;

  row.append(timeSpan, noteSpan, freqSpan);
  return row;
}

function renderTimeline(entries: readonly PitchLogEntry[]): void {
  timelineListEl.textContent = '';
  if (entries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'timeline-empty';
    empty.textContent = '尚無音高紀錄';
    timelineListEl.append(empty);
    return;
  }

  const recent = entries.slice(-100).reverse();
  const fragment = document.createDocumentFragment();
  for (const entry of recent) {
    fragment.append(createTimelineRow(entry));
  }
  timelineListEl.append(fragment);
}

function renderControls(): void {
  if (session.isCapturing) {
    statusBadge.textContent = '監聽中';
    statusBadge.classList.add('active');
    btnToggle.textContent = '停止監聽';
    btnToggle.classList.remove('primary');
    btnToggle.classList.add('danger');
  } else {
    statusBadge.textContent = '待命中';
    statusBadge.classList.remove('active');
    btnToggle.textContent = '開始監聽';
    btnToggle.classList.remove('danger');
    btnToggle.classList.add('primary');
  }
}

function renderAll(): void {
  renderControls();
  renderStats(session.stats);
  renderTimeline(session.entries);
  chart.render(session.entries);
}

function exportCsv(): void {
  if (session.entries.length === 0) return;
  const csv = formatCsv(session.entries);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `pitch-log-tab-${session.tabId}-${Date.now()}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function stopExternalCapture(): void {
  externalCapture.stop();
  const prevTabId = externalCaptureTabId;
  externalCaptureTabId = null;
  if (prevTabId !== null) {
    void chrome.runtime.sendMessage({ type: 'STOP_CAPTURE', tabId: prevTabId } satisfies ExtensionMessage);
  }
}

async function resolveActiveTab(): Promise<{ id: number; url?: string } | null> {
  if (!isExtensionContext()) return { id: 1 };
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id !== undefined ? { id: tab.id, url: tab.url } : null;
}

async function syncFromBackground(tabId: number, url?: string): Promise<void> {
  currentTabId = tabId;
  activeTabUrl = url;
  const response = (await chrome.runtime.sendMessage({
    type: 'GET_STATE',
    tabId,
  } satisfies ExtensionMessage)) as
    | { session: TabPitchSession; canTabCapture?: boolean; filterProfile?: AudioFilterProfile }
    | undefined;

  if (response?.filterProfile) {
    filterProfile = sanitizeFilterProfile(response.filterProfile);
    externalCapture.updateProfile(filterProfile);
    renderFilterControls();
  }

  if (response?.session && currentTabId === tabId) {
    session = response.session;
    canTabCapture = Boolean(response.canTabCapture);
    renderAll();
  }
}

btnToggle.addEventListener('click', () => {
  showError(null);
  if (!isExtensionContext()) {
    session.isCapturing = !session.isCapturing;
    renderControls();
    return;
  }
  if (currentTabId === null) return;

  if (session.isCapturing) {
    if (externalCaptureTabId === currentTabId) {
      stopExternalCapture();
    } else {
      void chrome.runtime.sendMessage({ type: 'STOP_CAPTURE', tabId: currentTabId } satisfies ExtensionMessage);
    }
    return;
  }

  if (!isCapturableTabUrl(activeTabUrl)) {
    showError(UNCAPTURABLE_TAB_MESSAGE);
    return;
  }

  if (canTabCapture) {
    void chrome.runtime.sendMessage({ type: 'START_CAPTURE', tabId: currentTabId } satisfies ExtensionMessage);
    return;
  }

  const targetTabId = currentTabId;
  // Must be invoked synchronously inside the click handler to keep user activation.
  void navigator.mediaDevices
    .getDisplayMedia({ video: true, audio: true })
    .then(async (stream) => {
      for (const track of stream.getVideoTracks()) {
        track.stop();
      }
      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        showError('未取得音訊，請在分享視窗勾選『分享分頁音訊』');
        return;
      }

      if (currentTabId !== targetTabId) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        return;
      }

      if (externalCaptureTabId !== null && externalCaptureTabId !== targetTabId) {
        stopExternalCapture();
      }

      externalCaptureTabId = targetTabId;
      audioTracks[0].addEventListener('ended', () => {
        if (externalCaptureTabId === targetTabId) {
          stopExternalCapture();
        }
      });

      await chrome.runtime.sendMessage({
        type: 'START_EXTERNAL_CAPTURE',
        tabId: targetTabId,
      } satisfies ExtensionMessage);
      externalCapture.updateProfile(filterProfile);
      await externalCapture.startWithStream(
        stream,
        {
          onPitch: (pitch, timestamp) => {
            if (externalCaptureTabId !== targetTabId) return;
            void chrome.runtime
              .sendMessage({
                type: 'OFFSCREEN_PITCH',
                tabId: targetTabId,
                pitch,
                timestamp,
              } satisfies ExtensionMessage)
              .catch(() => {});
          },
          onError: (err) => {
            if (externalCaptureTabId === targetTabId) {
              stopExternalCapture();
            }
            showError(err.message);
          },
        },
        { passthroughToDestination: false },
      );
    })
    .catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      if (message) {
        showError(`未取得分頁音訊授權：${message}`);
      }
    });
});

btnClear.addEventListener('click', () => {
  showError(null);
  if (!isExtensionContext()) {
    session.entries = [];
    session.stats = emptyStats();
    renderCurrentPitch(null);
    renderAll();
    return;
  }
  if (currentTabId === null) return;
  void chrome.runtime.sendMessage({ type: 'CLEAR_LOG', tabId: currentTabId } satisfies ExtensionMessage);
});

btnExport.addEventListener('click', exportCsv);

presetSelect.addEventListener('change', () => {
  const selected = presetSelect.value;
  if (isNamedFilterPreset(selected)) {
    applyFilterProfile(getPresetProfile(selected));
  }
});

rangeHp.addEventListener('input', applyCustomAdjustment);
rangeLp.addEventListener('input', applyCustomAdjustment);
rangeMidCut.addEventListener('input', applyCustomAdjustment);
rangeYin.addEventListener('input', applyCustomAdjustment);
chkSteepHp.addEventListener('change', applyCustomAdjustment);
chkCenter.addEventListener('change', applyCustomAdjustment);
btnResetFilter.addEventListener('click', () => {
  applyFilterProfile(getPresetProfile(DEFAULT_PRESET_ID));
});

if (isExtensionContext()) {
  chrome.runtime.onMessage.addListener((message: ExtensionMessage) => {
    if (message.type === 'STATE_SYNC') {
      if (message.filterProfile) {
        filterProfile = sanitizeFilterProfile(message.filterProfile);
        externalCapture.updateProfile(filterProfile);
        renderFilterControls();
      }
      if (message.session.tabId === externalCaptureTabId && !message.session.isCapturing) {
        externalCapture.stop();
        externalCaptureTabId = null;
      }
      if (message.session.tabId === currentTabId) {
        session = message.session;
        canTabCapture = message.canTabCapture;
        if (!session.isCapturing) {
          renderCurrentPitch(null);
        }
        renderAll();
      }
    } else if (message.type === 'PITCH_UPDATE' && message.tabId === currentTabId) {
      renderCurrentPitch(message.pitch);
      session.stats = message.stats;
      renderStats(session.stats);
      if (message.entry) {
        session.entries.push(message.entry);
        if (timelineListEl.querySelector('.timeline-empty')) {
          timelineListEl.textContent = '';
        }
        timelineListEl.prepend(createTimelineRow(message.entry));
        while (timelineListEl.children.length > 100) {
          timelineListEl.lastElementChild?.remove();
        }
      }
      chart.render(session.entries);
    } else if (message.type === 'CAPTURE_ERROR' && message.tabId === currentTabId) {
      showError(message.error);
    }
  });

  chrome.tabs.onActivated.addListener(({ tabId }) => {
    if (externalCaptureTabId !== null && externalCaptureTabId !== tabId) {
      stopExternalCapture();
    }
    showError(null);
    renderCurrentPitch(null);
    void syncFromBackground(tabId);
    void chrome.tabs
      .get(tabId)
      .then((tab) => {
        if (currentTabId === tabId) {
          activeTabUrl = tab.url;
        }
      })
      .catch(() => {});
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (tabId === currentTabId && changeInfo.url) {
      activeTabUrl = changeInfo.url;
    }
  });

  void resolveActiveTab().then((tab) => {
    if (tab !== null) {
      void syncFromBackground(tab.id, tab.url);
    }
  });
} else {
  renderFilterControls();
  renderAll();
}

// Expose preview/test hook when running outside extension or with ?demo=1
declare global {
  interface Window {
    __PITCH_MONITOR_TEST__?: {
      injectFrequencies: (frequencies: number[]) => void;
      getCsv: () => string;
    };
  }
}

function injectSimulatedFrequencies(frequencies: number[]): void {
  const baseTime = Date.now();
  session = createEmptySession(1);
  session.isCapturing = true;
  session.startedAt = baseTime;

  let lastPitch: PitchDetectionResult | null = null;
  frequencies.forEach((freq, idx) => {
    const info = frequencyToNoteInfo(freq);
    const elapsedSec = idx * 0.4;
    const entry: PitchLogEntry = {
      timestamp: baseTime + idx * 400,
      elapsedSec,
      note: info.note,
      midi: info.midi,
      frequencyHz: freq,
      cents: info.cents,
    };
    session.entries.push(entry);
    session.stats = updateStatsWithEntry(session.stats, entry);
    lastPitch = {
      frequency: freq,
      note: info.note,
      midi: info.midi,
      cents: info.cents,
      clarity: 0.98,
      rms: 0.25,
    };
  });

  renderCurrentPitch(lastPitch);
  renderAll();
}

window.__PITCH_MONITOR_TEST__ = {
  injectFrequencies: injectSimulatedFrequencies,
  getCsv: () => formatCsv(session.entries),
};

if (new URLSearchParams(window.location.search).get('demo') === '1') {
  injectSimulatedFrequencies([130.81, 164.81, 196.0, 261.63, 329.63, 440.0, 493.88, 523.25]);
}
