import type { PitchLogEntry, PitchStats, TabPitchSession } from './types';

export function emptyStats(): PitchStats {
  return {
    count: 0,
    minEntry: null,
    maxEntry: null,
  };
}

export function createEmptySession(tabId: number): TabPitchSession {
  return {
    tabId,
    isCapturing: false,
    startedAt: null,
    entries: [],
    stats: emptyStats(),
  };
}

export function computeStats(entries: readonly PitchLogEntry[]): PitchStats {
  if (entries.length === 0) {
    return emptyStats();
  }

  let minEntry = entries[0];
  let maxEntry = entries[0];

  for (let i = 1; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.frequencyHz < minEntry.frequencyHz) {
      minEntry = entry;
    }
    if (entry.frequencyHz > maxEntry.frequencyHz) {
      maxEntry = entry;
    }
  }

  return {
    count: entries.length,
    minEntry,
    maxEntry,
  };
}

export function updateStatsWithEntry(stats: PitchStats, entry: PitchLogEntry): PitchStats {
  return {
    count: stats.count + 1,
    minEntry:
      !stats.minEntry || entry.frequencyHz < stats.minEntry.frequencyHz ? entry : stats.minEntry,
    maxEntry:
      !stats.maxEntry || entry.frequencyHz > stats.maxEntry.frequencyHz ? entry : stats.maxEntry,
  };
}

export function formatCsv(entries: readonly PitchLogEntry[]): string {
  const header = 'timestamp,elapsed_sec,note,midi,frequency_hz';
  const rows = entries.map((entry) => {
    const ts = new Date(entry.timestamp).toISOString();
    return `${ts},${entry.elapsedSec.toFixed(2)},${entry.note},${entry.midi},${entry.frequencyHz.toFixed(2)}`;
  });
  return [header, ...rows].join('\n');
}
