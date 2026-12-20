# Tab Pitch Monitor

**English** | [繁體中文](./README.zh-TW.md)

Chrome Manifest V3 extension for real-time tab audio pitch detection, scrolling visualization, and CSV logging in the Side Panel.

## Features

- **Real-time Side Panel pitch detection**: Opens in the Chrome Side Panel when clicking the extension icon, capturing tab audio inside an offscreen document (`offscreen.html`) with the YIN algorithm (`50 Hz – 2000 Hz`, `fftSize = 4096`, sampled every `50 ms`) and a short-time stabilizer (`2` consecutive frames, max `1` semitone jump, `clarity >= 0.7`) to suppress single-frame noise spikes.
- **Current & recorded pitch display**: Shows the live note, frequency (`Hz`), and deviation (`cents`), alongside session statistics for highest note, lowest note, and total recorded entry count (logged at least `100 ms` apart, up to `5000` entries per tab), plus a recent timeline list (latest `100` entries).
- **Canvas scrolling pitch curve**: Renders a real-time pitch curve on a `C2 – C6` scale (MIDI `36 – 84`, reference lines at `C2`, `C3`, `C4`, `C5`, `C6`) with a rolling `30`-second window. Gaps longer than `0.6 s` break the line cleanly, and the latest sample is highlighted.
- **Genre filter presets & live tuning**: Includes 5 built-in presets (`pop-cover`, `acoustic-cover`, `vocal-male`, `vocal-female`, `instrument-solo`) plus collapsible custom fine-tune sliders (`centerExtract`, high-pass/low-pass cutoffs, mid-cut, YIN/RMS/clarity thresholds, and missed-frame tolerance). Changes hot-switch during active monitoring without restarting capture and persist in `chrome.storage.local`.
- **Automatic `getDisplayMedia` fallback**: Uses `tabCapture` when the active tab has been granted `activeTab` access; otherwise falls back to `getDisplayMedia({ video: true, audio: true })` (discarding video tracks immediately and disabling destination pass-through to prevent echo) with clear guidance on restricted browser/store URLs.
- **Audio pass-through (no mute)**: Routes the captured `MediaStreamAudioSourceNode` to both the `AnalyserNode` and `AudioContext.destination` when using `tabCapture`, so the original tab remains audible while monitoring.
- **Per-tab session storage & auto-cleanup**: Persists state and entries per tab in `chrome.storage.session` (`pitch_session_<tabId>`). When a tab is closed (`chrome.tabs.onRemoved`), capture stops (if active for that tab) and its session data is automatically removed from memory and storage.
- **One-click CSV export**: Exports recorded pitch entries for the active tab to a downloadable CSV file (`pitch-log-tab-<tabId>-<timestamp>.csv`).

## Installation

### Option 1: Download from GitHub Releases (No Dev Tools Required)

1. Download the latest `tab-pitch-monitor-v*.zip` from [GitHub Releases](https://github.com/DystopiaOwO/tab-pitch-monitor/releases/latest) and extract it (make sure `manifest.json` is directly inside the extracted folder).
2. Open `chrome://extensions` in Chrome and enable **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select the extracted folder.

### Option 2: Build from Source

Prerequisites: Node.js and [pnpm](https://pnpm.io/).

```bash
pnpm install
pnpm build
```

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select the generated `dist/` directory.

## Usage

1. Navigate to a tab playing audio (e.g., music or vocals).
2. Click the **Tab Pitch Monitor** toolbar icon to open the Side Panel.
3. Click **開始監聽** (Start) to begin capturing audio from the current tab. Only one tab is captured at a time; starting capture on another tab automatically stops the previous one.
4. Watch the live note reading, highest/lowest/count statistics, `C2 – C6` scrolling chart, and timeline list.
5. Click **停止監聽** (Stop) to pause capture, **清空** (Clear) to reset the current tab's log, or **匯出 CSV** (Export CSV) to download the recorded data.

> Note: The extension UI labels are currently in Traditional Chinese.

## CSV Export Format

The exported file uses the following columns:

- `timestamp`: ISO 8601 UTC timestamp
- `elapsed_sec`: Seconds elapsed since capture started (2 decimal places)
- `note`: Scientific pitch notation (e.g., `A4`, `C#5`)
- `midi`: Nearest integer MIDI note number
- `frequency_hz`: Detected frequency in Hz (2 decimal places)

Example:

```csv
timestamp,elapsed_sec,note,midi,frequency_hz
2026-12-20T08:00:00.000Z,0.00,C3,48,130.81
2026-12-20T08:00:00.400Z,0.40,E3,52,164.81
2026-12-20T08:00:00.800Z,0.80,G3,55,196.00
2026-12-20T08:00:01.200Z,1.20,C4,60,261.63
2026-12-20T08:00:02.000Z,2.00,A4,69,440.00
```

## Development

```bash
pnpm install     # Install dependencies
pnpm dev         # Start Vite dev server (append ?demo=1 to preview simulated data)
pnpm typecheck   # Run TypeScript type checking (tsc --noEmit)
pnpm test        # Run unit tests with Vitest
pnpm build       # Build extension bundle into dist/
```

## Architecture

```text
.
├── public/
│   └── manifest.json        # Chrome Manifest V3 configuration
├── src/
│   ├── core/                # Pitch detection, note conversion, stabilization, and session/CSV logic
│   │   ├── note.ts
│   │   ├── session.ts
│   │   ├── stabilizer.ts
│   │   ├── types.ts
│   │   └── yin.ts
│   ├── audio/               # Tab MediaStream capture and Web Audio pass-through analysis
│   │   └── capture.ts
│   ├── ui/                  # Side Panel UI controller, styles, and Canvas scrolling chart
│   │   ├── chart.ts
│   │   ├── sidepanel.css
│   │   └── sidepanel.ts
│   └── extension/           # MV3 service worker, offscreen document, and message types
│       ├── background.ts
│       ├── messages.ts
│       └── offscreen.ts
├── tests/
│   └── pitch.test.ts        # Vitest unit tests
├── offscreen.html           # Offscreen document entry
└── sidepanel.html           # Side Panel entry
```

## Permissions

Declared in [`public/manifest.json`](./public/manifest.json):

| Permission | Purpose |
| --- | --- |
| `tabCapture` | Obtain a media stream ID for the target tab via `chrome.tabCapture.getMediaStreamId`. |
| `sidePanel` | Display and open the monitoring interface in the Chrome Side Panel. |
| `offscreen` | Create `offscreen.html` to capture and analyze tab audio in Manifest V3. |
| `storage` | Persist per-tab session state and pitch logs in `chrome.storage.session`. |
| `tabs` | Query the active tab and listen to tab switch/close events (`onActivated`, `onRemoved`) to sync state and clean up closed-tab data. |
| `activeTab` | Grant temporary access to the active tab when invoked by the user. |

## License

[MIT](./LICENSE) © 2026 DystopiaOwO
