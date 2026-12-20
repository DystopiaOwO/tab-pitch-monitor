export type FilterPresetId =
  | 'pop-cover'
  | 'acoustic-cover'
  | 'vocal-male'
  | 'vocal-female'
  | 'instrument-solo'
  | 'custom';

export type NamedFilterPresetId = Exclude<FilterPresetId, 'custom'>;

export interface AudioFilterProfile {
  preset: FilterPresetId;
  centerExtract: boolean;
  steepHighPass: boolean;
  highPassHz: number;
  lowPassHz: number;
  midCutDb: number;
  midCutHz: number;
  yinThreshold: number;
  sustainYinThreshold: number;
  rmsThreshold: number;
  sustainRmsThreshold: number;
  minClarity: number;
  maxMissedFrames: number;
}

export const FILTER_PROFILE_STORAGE_KEY = 'pitch_filter_profile';

export const FILTER_PRESET_OPTIONS: ReadonlyArray<{ id: FilterPresetId; label: string }> = [
  { id: 'pop-cover', label: '流行 / 樂團 Cover' },
  { id: 'acoustic-cover', label: '吉他 / 鋼琴自彈自唱' },
  { id: 'vocal-male', label: '清唱 / 男聲' },
  { id: 'vocal-female', label: '清唱 / 女聲' },
  { id: 'instrument-solo', label: '純樂器獨奏' },
  { id: 'custom', label: '自訂微調' },
];

export const FILTER_PRESETS: Record<NamedFilterPresetId, AudioFilterProfile> = {
  'pop-cover': {
    preset: 'pop-cover',
    centerExtract: true,
    steepHighPass: true,
    highPassHz: 120,
    lowPassHz: 1200,
    midCutDb: -3,
    midCutHz: 260,
    yinThreshold: 0.28,
    sustainYinThreshold: 0.38,
    rmsThreshold: 0.005,
    sustainRmsThreshold: 0.0025,
    minClarity: 0.52,
    maxMissedFrames: 2,
  },
  'acoustic-cover': {
    preset: 'acoustic-cover',
    centerExtract: true,
    steepHighPass: false,
    highPassHz: 100,
    lowPassHz: 1300,
    midCutDb: -4,
    midCutHz: 260,
    yinThreshold: 0.25,
    sustainYinThreshold: 0.36,
    rmsThreshold: 0.004,
    sustainRmsThreshold: 0.002,
    minClarity: 0.54,
    maxMissedFrames: 3,
  },
  'vocal-male': {
    preset: 'vocal-male',
    centerExtract: false,
    steepHighPass: false,
    highPassHz: 75,
    lowPassHz: 900,
    midCutDb: 0,
    midCutHz: 260,
    yinThreshold: 0.18,
    sustainYinThreshold: 0.26,
    rmsThreshold: 0.004,
    sustainRmsThreshold: 0.002,
    minClarity: 0.65,
    maxMissedFrames: 2,
  },
  'vocal-female': {
    preset: 'vocal-female',
    centerExtract: false,
    steepHighPass: false,
    highPassHz: 140,
    lowPassHz: 1400,
    midCutDb: 0,
    midCutHz: 260,
    yinThreshold: 0.18,
    sustainYinThreshold: 0.26,
    rmsThreshold: 0.004,
    sustainRmsThreshold: 0.002,
    minClarity: 0.65,
    maxMissedFrames: 2,
  },
  'instrument-solo': {
    preset: 'instrument-solo',
    centerExtract: false,
    steepHighPass: false,
    highPassHz: 65,
    lowPassHz: 1800,
    midCutDb: 0,
    midCutHz: 260,
    yinThreshold: 0.2,
    sustainYinThreshold: 0.3,
    rmsThreshold: 0.003,
    sustainRmsThreshold: 0.0015,
    minClarity: 0.62,
    maxMissedFrames: 2,
  },
};

export const DEFAULT_PRESET_ID: NamedFilterPresetId = 'pop-cover';
export const DEFAULT_FILTER_PROFILE: Readonly<AudioFilterProfile> = FILTER_PRESETS[DEFAULT_PRESET_ID];

export function isNamedFilterPreset(value: unknown): value is NamedFilterPresetId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(FILTER_PRESETS, value);
}

export function getPresetProfile(preset: NamedFilterPresetId): AudioFilterProfile {
  return { ...FILTER_PRESETS[preset] };
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, value));
}

export function sanitizeFilterProfile(raw: unknown): AudioFilterProfile {
  if (!raw || typeof raw !== 'object') {
    return getPresetProfile(DEFAULT_PRESET_ID);
  }

  const candidate = raw as Partial<Record<keyof AudioFilterProfile, unknown>>;
  const preset: FilterPresetId =
    candidate.preset === 'custom'
      ? 'custom'
      : isNamedFilterPreset(candidate.preset)
        ? candidate.preset
        : DEFAULT_PRESET_ID;

  const base = isNamedFilterPreset(preset) ? FILTER_PRESETS[preset] : DEFAULT_FILTER_PROFILE;

  const highPassHz = clampNumber(candidate.highPassHz, 40, 400, base.highPassHz);
  const lowPassHz = Math.max(highPassHz + 100, clampNumber(candidate.lowPassHz, 400, 4000, base.lowPassHz));
  const yinThreshold = clampNumber(candidate.yinThreshold, 0.08, 0.45, base.yinThreshold);
  const sustainYinThreshold = Math.max(
    yinThreshold,
    clampNumber(candidate.sustainYinThreshold, 0.12, 0.55, base.sustainYinThreshold),
  );
  const rmsThreshold = clampNumber(candidate.rmsThreshold, 0.0005, 0.05, base.rmsThreshold);
  const sustainRmsThreshold = Math.min(
    rmsThreshold,
    clampNumber(candidate.sustainRmsThreshold, 0.0005, 0.05, base.sustainRmsThreshold),
  );

  return {
    preset,
    centerExtract: typeof candidate.centerExtract === 'boolean' ? candidate.centerExtract : base.centerExtract,
    steepHighPass: typeof candidate.steepHighPass === 'boolean' ? candidate.steepHighPass : base.steepHighPass,
    highPassHz,
    lowPassHz,
    midCutDb: clampNumber(candidate.midCutDb, -12, 0, base.midCutDb),
    midCutHz: clampNumber(candidate.midCutHz, 100, 600, base.midCutHz),
    yinThreshold,
    sustainYinThreshold,
    rmsThreshold,
    sustainRmsThreshold,
    minClarity: clampNumber(candidate.minClarity, 0.3, 0.95, base.minClarity),
    maxMissedFrames: Math.round(clampNumber(candidate.maxMissedFrames, 0, 6, base.maxMissedFrames)),
  };
}
