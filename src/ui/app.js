const state = {
  payload: null,
  connected: false,
  lastEventAt: 0,
  hasHydrated: false,
  fixingScanner: false,
  shuttingDown: false,
  theme: readStoredTheme(),
  notificationsEnabled: readStoredBoolean("futgg-price-bot:notifications-enabled", false),
  soundEnabled: readStoredBoolean("futgg-price-bot:alert-sound-enabled", true),
  soundArmed: false,
  sessionReminderEndsAt: readStoredNumber("futgg-price-bot:session-reminder-ends-at", null),
  sessionReminderNotified: readStoredBoolean("futgg-price-bot:session-reminder-notified", false),
  sessionReminderGraceUntil: 0,
  selectedPositions: new Set(),
  selectedRarities: new Set(),
  seenAlertKeys: new Set(),
};

const heartbeatBanner = document.querySelector("#heartbeat-banner");
const heartbeatDot = document.querySelector("#heartbeat-dot");
const heartbeatTitle = document.querySelector("#heartbeat-title");
const heartbeatNote = document.querySelector("#heartbeat-note");
const heartbeatPhase = document.querySelector("#heartbeat-phase");
const heartbeatCycle = document.querySelector("#heartbeat-cycle");
const heartbeatRefresh = document.querySelector("#heartbeat-refresh");
const heartbeatDuration = document.querySelector("#heartbeat-duration");
const heartbeatCompleted = document.querySelector("#heartbeat-completed");
const scannerHealthBadge = document.querySelector("#scanner-health-badge");
const scannerHealthNote = document.querySelector("#scanner-health-note");
const scannerFixButton = document.querySelector("#scanner-fix-button");
const trackedTerminal = document.querySelector("#tracked-terminal");
const trackedTerminalCommand = document.querySelector("#tracked-terminal-command");
const trackedTerminalSummary = document.querySelector("#tracked-terminal-summary");
const trackedTerminalProgressBar = document.querySelector("#tracked-terminal-progress-bar");
const candidateGrid = document.querySelector("#candidate-grid");
const historyList = document.querySelector("#history-list");
const scanTable = document.querySelector("#scan-table");
const liveNote = document.querySelector("#live-note");
const statusPill = document.querySelector("#status-pill");
const demoPill = document.querySelector("#demo-pill");
const countdownPill = document.querySelector("#countdown-pill");
const sessionReminderPill = document.querySelector("#session-reminder-pill");
const settingsForm = document.querySelector("#settings-form");
const formFeedback = document.querySelector("#form-feedback");
const startButton = document.querySelector("#start-button");
const pauseButton = document.querySelector("#pause-button");
const scanNowButton = document.querySelector("#scan-now-button");
const shutdownButton = document.querySelector("#shutdown-button");
const themeToggle = document.querySelector("#theme-toggle");
const notifyToggle = document.querySelector("#notify-toggle");
const soundToggle = document.querySelector("#sound-toggle");
const notificationStatus = document.querySelector("#notification-status");
const soundStatus = document.querySelector("#sound-status");
const positionChipGrid = document.querySelector("#position-chip-grid");
const positionChips = [...document.querySelectorAll(".position-chip")];
const rarityDropdown = document.querySelector("#rarity-dropdown");
const rarityTrigger = document.querySelector("#rarity-trigger");
const rarityTriggerLabel = document.querySelector("#rarity-trigger-label");
const rarityPanel = document.querySelector("#rarity-panel");
const rarityOptionList = document.querySelector("#rarity-option-list");
const rarityClearButton = document.querySelector("#rarity-clear-button");
const DEFAULT_RARITY_OPTIONS = [
  "Centurions",
  "Dreamchasers",
  "Dreamchasers Hero",
  "Dreamchasers Icon",
  "FC Pro Live",
  "Fantasy UT",
  "Fantasy UT Hero",
  "FUT Birthday",
  "FUT Birthday Icon",
  "FUT Immortals",
  "FUT Immortals Hero",
  "FUT Immortals Icon",
  "Future Stars",
  "Future Stars Evolution",
  "Grassroot Greats",
  "Grassroot Greats Hero",
  "Grassroot Greats Icon",
  "ICON",
  "Knockout Royalty",
  "NumeroFUT",
  "Radioactive",
  "Road to the Knockouts",
  "Team of the Season",
  "Team of the Week",
  "Team of the Year",
  "Thunderstruck",
  "Thunderstruck Icon",
  "Total Rush",
  "Track Stars",
  "Trailblazers",
  "Ultimate Scream Hero",
  "UT Heroes",
  "Winter Wildcards",
  "Winter Wildcards Hero",
  "Winter Wildcards Icon",
];
const DASHBOARD_WINDOW_NAME = "futgg-price-bot-dashboard";
const ALERT_SOUND_COOLDOWN_MS = 1_500;
const ALERT_NOTIFICATION_MAX_AGE_MS = 90_000;
const SESSION_REMINDER_DURATION_MS = 7 * 60 * 1_000;
const SESSION_REMINDER_STARTUP_GRACE_MS = 15_000;
const SESSION_REMINDER_ENDS_AT_KEY = "futgg-price-bot:session-reminder-ends-at";
const SESSION_REMINDER_NOTIFIED_KEY = "futgg-price-bot:session-reminder-notified";
const SCANNER_STARTUP_GRACE_MS = 60_000;
const SCANNER_STUCK_GRACE_MS = 15_000;
const MIN_EVENT_STREAM_STALE_MS = 15_000;
const MAX_EVENT_STREAM_STALE_MS = 90_000;
const STATE_FALLBACK_POLL_MS = 5_000;
let alertAudioContext = null;
let alertSoundPrimer = null;
let alertSoundDataUrl = null;
let lastAlertSoundAt = 0;
let pendingRenderPayload = null;
let pendingRenderOptions = {};
let renderFramePending = false;
let stateRefreshInFlight = false;
let lastStateRefreshAt = 0;

function readStoredValue(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStoredValue(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore local storage failures and keep the dashboard usable.
  }
}

function removeStoredValue(key) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore local storage failures and keep the dashboard usable.
  }
}

function readStoredBoolean(key, fallbackValue) {
  const value = readStoredValue(key);

  if (value === null) {
    return fallbackValue;
  }

  return value === "true";
}

function readStoredNumber(key, fallbackValue) {
  const value = readStoredValue(key);

  if (value === null) {
    return fallbackValue;
  }

  const parsedValue = Number.parseInt(value, 10);
  return Number.isFinite(parsedValue) ? parsedValue : fallbackValue;
}

function readStoredTheme() {
  const value = readStoredValue("futgg-price-bot:theme");
  return value === "dark" ? "dark" : "light";
}

function markEventStreamActivity() {
  state.lastEventAt = Date.now();
  state.connected = true;
}

function getFreshnessWindowMs(payload = state.payload) {
  const pollSeconds = Number.isFinite(payload?.config?.pollSeconds) ? payload.config.pollSeconds : 20;
  const lastScanDurationMs = Number.isFinite(payload?.scanner?.lastScanDurationMs) ? payload.scanner.lastScanDurationMs : 0;
  const graceMs = payload?.scanner?.status === "scanning" ? 15_000 : 8_000;

  return Math.max(
    MIN_EVENT_STREAM_STALE_MS,
    Math.min(MAX_EVENT_STREAM_STALE_MS, pollSeconds * 1_000 + lastScanDurationMs + graceMs),
  );
}

function streamLooksFresh(payload = state.payload) {
  return state.lastEventAt > 0 && Date.now() - state.lastEventAt <= getFreshnessWindowMs(payload);
}

function audioContextSupported() {
  return typeof window.AudioContext === "function" || typeof window.webkitAudioContext === "function";
}

function htmlAudioSupported() {
  return typeof window.Audio === "function";
}

function soundSupported() {
  return audioContextSupported() || htmlAudioSupported();
}

function ensureAlertAudioContext() {
  if (!audioContextSupported()) {
    return null;
  }

  if (!alertAudioContext) {
    const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
    alertAudioContext = new AudioContextCtor();
  }

  return alertAudioContext;
}

function setSoundArmed(nextValue) {
  if (state.soundArmed === nextValue) {
    return;
  }

  state.soundArmed = nextValue;

  if (soundStatus) {
    updateSoundUi();
  }
}

function encodeBase64(bytes) {
  let binary = "";

  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }

  return window.btoa(binary);
}

function buildAlertSoundDataUrl() {
  if (alertSoundDataUrl) {
    return alertSoundDataUrl;
  }

  const sampleRate = 22_050;
  const durationSeconds = 0.44;
  const sampleCount = Math.floor(sampleRate * durationSeconds);
  const pcm = new Int16Array(sampleCount);

  for (let index = 0; index < sampleCount; index += 1) {
    const time = index / sampleRate;
    const firstEnvelope = time < 0.17 ? Math.sin((Math.PI * time) / 0.17) ** 2 : 0;
    const secondOffset = time - 0.22;
    const secondEnvelope = secondOffset >= 0 && secondOffset < 0.16 ? Math.sin((Math.PI * secondOffset) / 0.16) ** 2 : 0;
    const firstTone =
      firstEnvelope * (0.72 * Math.sin(2 * Math.PI * 880 * time) + 0.28 * Math.sin(2 * Math.PI * 1320 * time));
    const secondTone =
      secondEnvelope *
      (0.6 * Math.sin(2 * Math.PI * 988 * secondOffset) + 0.24 * Math.sin(2 * Math.PI * 1480 * secondOffset));
    const sample = Math.max(-1, Math.min(1, (firstTone + secondTone) * 0.58));
    pcm[index] = Math.round(sample * 32_767);
  }

  const dataBytes = new Uint8Array(pcm.length * 2);
  for (let index = 0; index < pcm.length; index += 1) {
    const value = pcm[index];
    dataBytes[index * 2] = value & 0xff;
    dataBytes[index * 2 + 1] = (value >> 8) & 0xff;
  }

  const wavBytes = new Uint8Array(44 + dataBytes.length);
  const view = new DataView(wavBytes.buffer);
  const writeText = (offset, text) => {
    for (let index = 0; index < text.length; index += 1) {
      wavBytes[offset + index] = text.charCodeAt(index);
    }
  };

  writeText(0, "RIFF");
  view.setUint32(4, 36 + dataBytes.length, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, dataBytes.length, true);
  wavBytes.set(dataBytes, 44);

  alertSoundDataUrl = `data:audio/wav;base64,${encodeBase64(wavBytes)}`;
  return alertSoundDataUrl;
}

function ensureAlertSoundPrimer() {
  if (!htmlAudioSupported()) {
    return null;
  }

  if (!alertSoundPrimer) {
    alertSoundPrimer = new window.Audio(buildAlertSoundDataUrl());
    alertSoundPrimer.preload = "auto";
  }

  return alertSoundPrimer;
}

async function unlockHtmlAlertAudio() {
  const primer = ensureAlertSoundPrimer();

  if (!primer) {
    return false;
  }

  try {
    primer.pause();
    primer.currentTime = 0;
    primer.muted = true;
    const playAttempt = primer.play();

    if (playAttempt && typeof playAttempt.then === "function") {
      await playAttempt;
    }

    primer.pause();
    primer.currentTime = 0;
    primer.muted = false;
    return true;
  } catch {
    primer.muted = false;
    return false;
  }
}

async function unlockAlertAudio() {
  let contextUnlocked = false;
  const context = ensureAlertAudioContext();

  if (context) {
    if (context.state === "suspended") {
      try {
        await context.resume();
      } catch {
        contextUnlocked = false;
      }
    }

    if (context.state === "running") {
      contextUnlocked = true;
    }
  }

  const htmlUnlocked = await unlockHtmlAlertAudio();
  const unlocked = contextUnlocked || htmlUnlocked;

  if (unlocked) {
    setSoundArmed(true);
  }

  return unlocked;
}

async function playHtmlAlertSound() {
  if (!htmlAudioSupported()) {
    return false;
  }

  try {
    const audio = new window.Audio(buildAlertSoundDataUrl());
    audio.preload = "auto";
    audio.volume = 1;
    const playAttempt = audio.play();

    if (playAttempt && typeof playAttempt.then === "function") {
      await playAttempt;
    }

    setSoundArmed(true);
    return true;
  } catch {
    return false;
  }
}

async function playAlertSound({ skipCooldown = false } = {}) {
  if (!state.soundEnabled) {
    return false;
  }

  const now = Date.now();

  if (!skipCooldown && now - lastAlertSoundAt < ALERT_SOUND_COOLDOWN_MS) {
    return false;
  }

  if (await playHtmlAlertSound()) {
    lastAlertSoundAt = now;
    return true;
  }

  const context = ensureAlertAudioContext();

  if (!context) {
    return false;
  }

  if (context.state !== "running") {
    const unlocked = await unlockAlertAudio();

    if (!unlocked) {
      return false;
    }
  }

  const notes = [
    { offset: 0, duration: 0.18, baseFrequency: 880, shimmerFrequency: 1320, peakGain: 0.22 },
    { offset: 0.22, duration: 0.16, baseFrequency: 988, shimmerFrequency: 1480, peakGain: 0.17 },
  ];

  for (const note of notes) {
    const startTime = context.currentTime + 0.01 + note.offset;
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(note.peakGain, startTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + note.duration);
    gain.connect(context.destination);

    const baseOscillator = context.createOscillator();
    baseOscillator.type = "triangle";
    baseOscillator.frequency.setValueAtTime(note.baseFrequency, startTime);
    baseOscillator.frequency.exponentialRampToValueAtTime(note.baseFrequency * 1.2, startTime + note.duration * 0.7);
    baseOscillator.connect(gain);

    const shimmerOscillator = context.createOscillator();
    shimmerOscillator.type = "sine";
    shimmerOscillator.frequency.setValueAtTime(note.shimmerFrequency, startTime);
    shimmerOscillator.frequency.exponentialRampToValueAtTime(
      note.shimmerFrequency * 1.12,
      startTime + note.duration * 0.6,
    );
    shimmerOscillator.connect(gain);

    baseOscillator.start(startTime);
    shimmerOscillator.start(startTime + 0.01);
    baseOscillator.stop(startTime + note.duration);
    shimmerOscillator.stop(startTime + note.duration * 0.9);

    window.setTimeout(() => {
      baseOscillator.disconnect();
      shimmerOscillator.disconnect();
      gain.disconnect();
    }, 1_000);
  }

  lastAlertSoundAt = now;
  setSoundArmed(true);
  return true;
}

function getDashboardUrl() {
  return new URL("/", window.location.href).href;
}

function registerDashboardWindow() {
  try {
    if (window.name !== DASHBOARD_WINDOW_NAME) {
      window.name = DASHBOARD_WINDOW_NAME;
    }
  } catch {
    // Ignore browser restrictions and keep the dashboard usable.
  }
}

function openOrFocusDashboard() {
  const dashboardUrl = getDashboardUrl();

  try {
    const dashboardWindow = window.open(dashboardUrl, DASHBOARD_WINDOW_NAME);
    dashboardWindow?.focus?.();
  } catch {
    window.open(dashboardUrl, "_blank", "noopener,noreferrer");
  }
}

function splitCommaList(value) {
  if (Array.isArray(value)) {
    return [...new Set(value.map((entry) => String(entry ?? "").trim()).filter(Boolean))];
  }

  return [...new Set(String(value ?? "").split(",").map((entry) => entry.trim()).filter(Boolean))];
}

function formatSelectionSummary(values, emptyLabel, noun) {
  if (!values.length) {
    return emptyLabel;
  }

  if (values.length <= 2) {
    return values.join(", ");
  }

  return `${values.length} ${noun} selected`;
}

function formatCoins(value) {
  if (!Number.isFinite(value)) {
    return "n/a";
  }

  if (Math.abs(value) >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1")}M`;
  }

  if (Math.abs(value) >= 1_000) {
    return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  }

  return `${Math.round(value)}`;
}

function formatSignedCoins(value) {
  if (!Number.isFinite(value)) {
    return "n/a";
  }

  return `${value >= 0 ? "+" : ""}${formatCoins(value)}`;
}

function formatPercent(value) {
  if (!Number.isFinite(value)) {
    return "n/a";
  }

  return `${value >= 0 ? "+" : ""}${(value * 100).toFixed(1)}%`;
}

function formatMomentum(value) {
  if (!Number.isFinite(value)) {
    return "n/a";
  }

  return `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;
}

function formatAge(seconds) {
  if (!Number.isFinite(seconds)) {
    return "n/a";
  }

  if (seconds < 60) {
    return `${seconds}s`;
  }

  return `${Math.round(seconds / 60)}m`;
}

function formatElapsedMs(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) {
    return "n/a";
  }

  const seconds = Math.round(milliseconds / 1_000);

  if (seconds < 60) {
    return `${seconds}s`;
  }

  const minutes = Math.round(seconds / 60);

  if (minutes < 60) {
    return `${minutes}m`;
  }

  const hours = Math.round(minutes / 60);
  return `${hours}h`;
}

function formatScanDuration(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) {
    return "--";
  }

  const seconds = milliseconds / 1_000;

  if (seconds < 60) {
    const roundedSeconds = Math.round(seconds * 10) / 10;
    return `${Number.isInteger(roundedSeconds) ? roundedSeconds.toFixed(0) : roundedSeconds.toFixed(1)}s`;
  }

  const wholeMinutes = Math.floor(seconds / 60);
  const remainingSeconds = Math.round(seconds % 60);

  if (remainingSeconds === 0) {
    return `${wholeMinutes}m`;
  }

  return `${wholeMinutes}m ${remainingSeconds}s`;
}

function formatClockCountdown(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) {
    return "--:--";
  }

  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function getSessionReminderRemainingMs(now = Date.now()) {
  if (!Number.isFinite(state.sessionReminderEndsAt)) {
    return null;
  }

  return Math.max(0, state.sessionReminderEndsAt - now);
}

function startSessionReminder({ startedAt = Date.now(), graceMs = 0 } = {}) {
  state.sessionReminderEndsAt = startedAt + SESSION_REMINDER_DURATION_MS;
  state.sessionReminderNotified = false;
  state.sessionReminderGraceUntil = graceMs > 0 ? startedAt + graceMs : 0;
  writeStoredValue(SESSION_REMINDER_ENDS_AT_KEY, String(state.sessionReminderEndsAt));
  writeStoredValue(SESSION_REMINDER_NOTIFIED_KEY, "false");
}

function clearSessionReminder() {
  state.sessionReminderEndsAt = null;
  state.sessionReminderNotified = false;
  state.sessionReminderGraceUntil = 0;
  removeStoredValue(SESSION_REMINDER_ENDS_AT_KEY);
  removeStoredValue(SESSION_REMINDER_NOTIFIED_KEY);
}

function showSessionStopNotification() {
  if (!notificationsSupported() || Notification.permission !== "granted") {
    return;
  }

  const notification = new Notification("7-minute run finished", {
    body: "Stop the bot if you're done sniping.",
    tag: "futgg-price-bot-session-reminder",
  });

  notification.onclick = () => {
    openOrFocusDashboard();
    notification.close();
  };
}

function maybeTriggerSessionReminder() {
  if (!Number.isFinite(state.sessionReminderEndsAt) || state.sessionReminderNotified) {
    return;
  }

  if (Date.now() < state.sessionReminderEndsAt) {
    return;
  }

  state.sessionReminderNotified = true;
  writeStoredValue(SESSION_REMINDER_NOTIFIED_KEY, "true");
  showSessionStopNotification();
  playAlertSound({ skipCooldown: true });
  formFeedback.textContent = "7-minute run finished. Stop the bot if you're done sniping.";
}

function syncSessionReminderWithScanner(payload) {
  const scannerRunning = Boolean(payload?.scanner?.running);

  if (scannerRunning) {
    state.sessionReminderGraceUntil = 0;
    return;
  }

  if (Number.isFinite(state.sessionReminderEndsAt) && Date.now() >= state.sessionReminderGraceUntil) {
    clearSessionReminder();
  }
}

function formatScannerPhase(phase) {
  const normalized = String(phase || "idle");
  const labels = {
    idle: "Idle",
    starting: "Starting",
    browser: "Booting browser",
    "loading-board": "Loading board",
    "loading-filters": "Refreshing filters",
    "pricing-api": "Pricing API",
    "pricing-fallback": "Player-page fallback",
    scoring: "Scoring cards",
    "enriching-hints": "EA search hints",
    "alert-tracking": "Tracking alerts",
    waiting: "Waiting",
    paused: "Paused",
    error: "Error",
  };

  return labels[normalized] || normalized.replace(/-/g, " ");
}

function formatRelativeSaleTime(sale) {
  const timestamp = Date.parse(String(sale?.soldDate ?? sale?.timeSold ?? ""));

  if (!Number.isFinite(timestamp)) {
    return "n/a";
  }

  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));

  if (seconds < 60) {
    return `${seconds}s ago`;
  }

  if (seconds < 3_600) {
    return `${Math.round(seconds / 60)}m ago`;
  }

  if (seconds < 86_400) {
    return `${Math.round(seconds / 3_600)}h ago`;
  }

  return `${Math.round(seconds / 86_400)}d ago`;
}

function renderRecentSales(sales) {
  const resolvedSales = Array.isArray(sales) ? sales.slice(0, 5) : [];
  const rows = [];

  for (const sale of resolvedSales) {
    rows.push(`
      <div class="sale-row">
        <strong>${formatCoins(sale.price)}</strong>
        <small>${escapeHtml(formatRelativeSaleTime(sale))}</small>
      </div>
    `);
  }

  while (rows.length < 5) {
    rows.push(`
      <div class="sale-row sale-row-placeholder" aria-hidden="true">
        <strong>--</strong>
        <small>--</small>
      </div>
    `);
  }

  return `
    <div class="recent-sales-panel${resolvedSales.length ? "" : " is-empty"}">
      <span class="recent-sales-label">Last 5 sales</span>
      <div class="recent-sales-table">
        ${rows.join("")}
      </div>
    </div>
  `;
}

function renderEaSearchHint(hint) {
  if (!hint?.recipe) {
    return "";
  }

  return `
    <div class="ea-search-hint">
      <div class="ea-search-topline">
        <span class="ea-search-kicker">EA search</span>
        <span class="reason-badge tone-${escapeHtml(hint.tone || "muted")}">${escapeHtml(hint.badge || "Manual check")}</span>
      </div>
      <strong>${escapeHtml(hint.recipe)}</strong>
      <p>${escapeHtml(hint.detail || "")}</p>
    </div>
  `;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function statusMetaForCard(card) {
  const reasons = card.rejectionReasons ?? [];

  if (card.qualifies) {
    return {
      label: "live",
      tone: "positive",
    };
  }

  if (reasons.includes("auction-wall")) {
    return {
      label: "auction wall",
      tone: "warning",
    };
  }

  if (reasons.includes("rebounded-above-floor")) {
    return {
      label: "rebounded",
      tone: "danger",
    };
  }

  if (reasons.includes("stale-price")) {
    return {
      label: "stale",
      tone: "cool",
    };
  }

  if (reasons.includes("low-liquidity")) {
    return {
      label: "thin market",
      tone: "muted",
    };
  }

  if (reasons.includes("profit-after-tax-too-low")) {
    return {
      label: "low profit",
      tone: "caution",
    };
  }

  if (reasons.includes("fetch-error")) {
    return {
      label: card.fetchDeferred ? "deferred" : "unresolved",
      tone: card.fetchDeferred ? "cool" : "caution",
    };
  }

  return {
    label: reasons[0] || "watch",
    tone: "muted",
  };
}

function candidateTone(card) {
  if (card.conservativeNetProfit >= 8_000 && card.belowAllRecentSales) {
    return "candidate-strong";
  }

  if (card.conservativeNetProfit >= 4_000) {
    return "candidate-good";
  }

  return "candidate-watch";
}

function candidateSignal(card) {
  if (card.conservativeNetProfit > 20_000) {
    return {
      label: "Hot undercut 🔥",
      tone: "hot",
    };
  }

  if (card.belowAllRecentSales) {
    return {
      label: "Clean undercut",
      tone: "positive",
    };
  }

  return {
    label: "Live edge",
    tone: "warning",
  };
}

function confidenceMeta(score) {
  if (!Number.isFinite(score)) {
    return {
      label: "Conf --",
      tone: "muted",
    };
  }

  if (score >= 75) {
    return {
      label: `Conf ${Math.round(score)}`,
      tone: "positive",
    };
  }

  if (score >= 55) {
    return {
      label: `Conf ${Math.round(score)}`,
      tone: "cool",
    };
  }

  return {
    label: `Conf ${Math.round(score)}`,
    tone: "caution",
  };
}

function describeActiveFilters(config = {}) {
  const parts = [];

  if (config.onlySpecialCards === false) {
    parts.push("special + base cards");
  }

  if (Number.isFinite(config.minOverall) && config.minOverall > 0) {
    parts.push(`OVR >= ${config.minOverall}`);
  }

  if (Number.isFinite(config.maxOverall) && config.maxOverall < 99) {
    parts.push(`OVR <= ${config.maxOverall}`);
  }

  if (Number.isFinite(config.minPrice) && config.minPrice > 0) {
    parts.push(`price >= ${formatCoins(config.minPrice)}`);
  }

  if (Number.isFinite(config.maxPrice) && config.maxPrice < 15_000_000) {
    parts.push(`price <= ${formatCoins(config.maxPrice)}`);
  }

  if ((config.filterPositions ?? []).length) {
    parts.push(`positions ${config.filterPositions.join(", ")}`);
  }

  if (config.onlyPrimaryPositions) {
    parts.push("primary positions only");
  }

  if ((config.filterRarities ?? []).length) {
    parts.push(`rarities ${config.filterRarities.join(", ")}`);
  }

  return parts.join(" | ");
}

function buildHeartbeatSummary(summary = {}, pricingStats = {}) {
  const fetched = Number.isFinite(summary.scanned) ? summary.scanned : 0;
  const live = Number.isFinite(summary.liveCandidates) ? summary.liveCandidates : 0;
  const skipped = Math.max(0, fetched - live);
  const apiAttempted =
    (Number.isFinite(pricingStats.apiOk) ? pricingStats.apiOk : 0) +
    (Number.isFinite(pricingStats.apiFailed) ? pricingStats.apiFailed : 0);
  const parts = [`${fetched} fetched`, `${live} live`, `${skipped} skipped`];

  if (Number.isFinite(summary.auctionWallCards) && summary.auctionWallCards > 0) {
    parts.push(`${summary.auctionWallCards} walls`);
  }

  if (Number.isFinite(summary.lowLiquiditySkipped) && summary.lowLiquiditySkipped > 0) {
    parts.push(`${summary.lowLiquiditySkipped} thin`);
  }

  if (Number.isFinite(summary.unresolvedPriceChecks) && summary.unresolvedPriceChecks > 0) {
    parts.push(`${summary.unresolvedPriceChecks} unresolved`);
  }

  if (Number.isFinite(summary.freshPriceShare)) {
    parts.push(`${summary.freshPriceShare}% fresh`);
  }

  if (Number.isFinite(pricingStats.apiOk) && apiAttempted > 0) {
    parts.push(`api ${pricingStats.apiOk}/${apiAttempted}`);
  }

  if (Number.isFinite(pricingStats.cachedRejectedReused) && pricingStats.cachedRejectedReused > 0) {
    parts.push(`${pricingStats.cachedRejectedReused} reused`);
  }

  if (Number.isFinite(pricingStats.fallbackAttempted) && pricingStats.fallbackAttempted > 0) {
    parts.push(`fallback ${pricingStats.fallbackOk || 0}/${pricingStats.fallbackAttempted}`);
  }

  if (Number.isFinite(pricingStats.fallbackSkipped) && pricingStats.fallbackSkipped > 0) {
    parts.push(`${pricingStats.fallbackSkipped} deferred`);
  }

  return parts.join(" | ");
}


function renderTrackedTerminal(payload) {
  const scanner = payload.scanner ?? {};
  const priorityQueue = (scanner.priorityQueue ?? []).slice(0, 12);
  const visibleSlots = Math.min(
    12,
    Math.max(
      priorityQueue.length,
      Number.isFinite(scanner.expectedPricingCount) ? scanner.expectedPricingCount : 0,
      Number.isFinite(payload.config?.listSize) ? payload.config.listSize : 0,
      6,
    ),
  );
  const expectedPricingCount =
    Number.isFinite(scanner.expectedPricingCount) && scanner.expectedPricingCount > 0
      ? scanner.expectedPricingCount
      : priorityQueue.length;
  const resolvedPricingCount =
    Number.isFinite(scanner.resolvedPricingCount) && scanner.resolvedPricingCount >= 0
      ? scanner.resolvedPricingCount
      : priorityQueue.filter((entry) => ["live", "scored", "unresolved", "deferred"].includes(entry.status)).length;
  const live = priorityQueue.filter((entry) => entry.status === "live").length;
  const rejected = priorityQueue.filter((entry) => entry.status === "scored").length;
  const unresolved = priorityQueue.filter((entry) => ["unresolved", "deferred"].includes(entry.status)).length;
  const reused = priorityQueue.filter((entry) => entry.source === "cached").length;
  const active = priorityQueue.filter((entry) => ["queued", "fetching", "priced"].includes(entry.status)).length;
  const progressPercent = expectedPricingCount
    ? Math.min(100, Math.round((resolvedPricingCount / expectedPricingCount) * 100))
    : 0;
  const trackedTotal = Math.max(priorityQueue.length, expectedPricingCount, visibleSlots);

  trackedTerminal.dataset.tone = scanner.status === "scanning" ? "active" : priorityQueue.length ? "settled" : "idle";
  trackedTerminalCommand.textContent = scanner.status === "scanning"
    ? `checking ${expectedPricingCount || trackedTotal} priority cards${reused ? `, ${reused} reused` : ""}...`
    : priorityQueue.length
      ? `last cycle settled ${resolvedPricingCount}/${expectedPricingCount || trackedTotal} checks`
      : "waiting for the next FUT.GG priority batch...";
  trackedTerminalSummary.textContent = priorityQueue.length
    ? `${live} live | ${rejected} rejected${unresolved ? ` | ${unresolved} unresolved` : ""}${reused ? ` | ${reused} reused` : ""} | ${active} active`
    : `${trackedTotal} slots ready`;
  trackedTerminalProgressBar.style.width = `${progressPercent}%`;

}

function getScannerHealth(payload) {
  const scanner = payload?.scanner ?? {};
  const pollSeconds = Number.isFinite(payload?.config?.pollSeconds) ? payload.config.pollSeconds : 20;
  const lastScanDurationMs = Number.isFinite(scanner.lastScanDurationMs) ? scanner.lastScanDurationMs : 15_000;
  const generatedAtTimestamp = Date.parse(String(scanner.lastCompletedAt ?? scanner.generatedAt ?? ""));
  const startedAtTimestamp = Date.parse(String(payload?.app?.startedAt ?? ""));
  const scanStartedAtTimestamp = Date.parse(String(scanner.scanStartedAt ?? ""));
  const lastProgressAtTimestamp = Date.parse(String(scanner.lastProgressAt ?? ""));
  const lastCompletedAgeMs = Number.isFinite(generatedAtTimestamp) ? Date.now() - generatedAtTimestamp : null;
  const startupAgeMs = Number.isFinite(startedAtTimestamp) ? Date.now() - startedAtTimestamp : null;
  const scanAgeMs = Number.isFinite(scanStartedAtTimestamp) ? Date.now() - scanStartedAtTimestamp : null;
  const progressAgeMs = Number.isFinite(lastProgressAtTimestamp) ? Date.now() - lastProgressAtTimestamp : null;
  const expectedCycleMs = pollSeconds * 1_000 + lastScanDurationMs + SCANNER_STUCK_GRACE_MS;
  const stalledProgressMs = Math.max(30_000, Math.min(180_000, expectedCycleMs));
  const streamFresh = streamLooksFresh();

  if (!streamFresh) {
    return {
      tone: "cool",
      label: "Dashboard reconnecting",
      note: "The live event stream is reconnecting. This does not automatically mean the scanner is stuck.",
      canFix: false,
      isStuck: false,
    };
  }

  if (scanner.running && !scanner.lastCompletedAt && !scanner.generatedAt) {
    const startupLooksStuck = Number.isFinite(startupAgeMs) && startupAgeMs > SCANNER_STARTUP_GRACE_MS;

    return startupLooksStuck
      ? {
          tone: "danger",
          label: "Startup looks stuck",
          note: "The scanner has not completed its first cycle yet. Fix now will rebuild the local browser session.",
          canFix: true,
          isStuck: true,
        }
      : {
          tone: "cool",
          label: "Scanner starting",
          note: "Waiting for the first completed scan from the local bot.",
          canFix: false,
          isStuck: false,
        };
  }

  const looksStuck =
    scanner.running &&
    scanner.status === "scanning" &&
    Number.isFinite(scanAgeMs) &&
    Number.isFinite(progressAgeMs) &&
    scanAgeMs > stalledProgressMs &&
    progressAgeMs > stalledProgressMs;

  if (looksStuck) {
    return {
      tone: "danger",
      label: "Scanner looks stuck",
      note: Number.isFinite(progressAgeMs)
        ? `No scanner progress for ${formatElapsedMs(progressAgeMs)} during ${formatScannerPhase(scanner.activePhase)}. Fix now will restart the browser session and polling loop.`
        : "The scanner is stuck mid-refresh. Fix now will restart the browser session and polling loop.",
      canFix: true,
      isStuck: true,
    };
  }

  if (!scanner.running) {
    return {
      tone: "warn",
      label: "Scanner paused",
      note: "The local scanner is not polling right now. Fix now will start it again.",
      canFix: true,
      isStuck: false,
    };
  }

  if (scanner.status === "scanning") {
    return {
      tone: "positive",
      label: "Scanner healthy",
      note:
        Number.isFinite(scanner.expectedPricingCount) && scanner.expectedPricingCount > 0
          ? `${formatScannerPhase(scanner.activePhase)} | ${scanner.resolvedPricingCount || 0}/${scanner.expectedPricingCount} pricing checks settled in this cycle.`
          : Number.isFinite(lastCompletedAgeMs)
            ? `Last completed scan was ${formatElapsedMs(lastCompletedAgeMs)} ago. A fresh refresh is running now.`
            : "A fresh refresh is running now.",
      canFix: false,
      isStuck: false,
    };
  }

  return {
    tone: "positive",
    label: "Scanner healthy",
    note: scanner.nextRefreshAt
      ? `Next refresh is scheduled. Use Fix now only if the cycle counter stops moving.`
      : "The local scanner is ready for the next poll.",
    canFix: false,
    isStuck: false,
  };
}

function getScannerTiming(payload) {
  const scanner = payload?.scanner ?? {};
  const pollSeconds = Number.isFinite(payload?.config?.pollSeconds) ? payload.config.pollSeconds : 20;
  const generatedAtTimestamp = Date.parse(String(scanner.lastCompletedAt ?? scanner.generatedAt ?? ""));
  const lastCompletedAgeMs = Number.isFinite(generatedAtTimestamp) ? Math.max(0, Date.now() - generatedAtTimestamp) : null;
  const lastScanDurationMs = Number.isFinite(scanner.lastScanDurationMs) ? scanner.lastScanDurationMs : null;
  const expectedCycleMs =
    pollSeconds * 1_000 +
    (Number.isFinite(lastScanDurationMs) ? lastScanDurationMs : 0) +
    SCANNER_STUCK_GRACE_MS;

  let durationTone = "tone-muted";
  if (Number.isFinite(lastScanDurationMs)) {
    durationTone =
      lastScanDurationMs <= pollSeconds * 1_000
        ? "tone-positive"
        : lastScanDurationMs <= pollSeconds * 2_000
          ? "tone-cool"
          : "tone-warn";
  }

  let completedTone = "tone-muted";
  if (Number.isFinite(lastCompletedAgeMs)) {
    completedTone =
      !scanner.running
        ? "tone-warn"
        : lastCompletedAgeMs <= pollSeconds * 1_000
          ? "tone-positive"
          : lastCompletedAgeMs <= expectedCycleMs
            ? "tone-cool"
            : "tone-danger";
  }

  return {
    durationLabel: Number.isFinite(lastScanDurationMs) ? `Last scan ${formatScanDuration(lastScanDurationMs)}` : "Last scan --",
    durationTone,
    completedLabel: Number.isFinite(lastCompletedAgeMs)
      ? `Completed ${formatElapsedMs(lastCompletedAgeMs)} ago`
      : "Completed --",
    completedTone,
    lastCompletedAgeMs,
  };
}

function renderHeartbeat(payload) {
  const scanner = payload.scanner ?? {};
  const summary = payload.summary ?? {};
  const pricingStats = scanner.lastPricingStats ?? {};
  const status = String(scanner.status || "idle");
  const health = getScannerHealth(payload);
  const streamFresh = streamLooksFresh();

  let title = "Waiting for the bot";
  let note = "The scanner will show its live status here.";
  let tone = "idle";

  if (!streamFresh) {
    title = "Dashboard is reconnecting";
    note = health.note;
    tone = "offline";
  } else if (health.isStuck) {
    title = "Scanner needs recovery";
    note = health.note;
    tone = "offline";
  } else if (status === "scanning") {
    title = "Bot is scanning FUT.GG right now";
    note = buildHeartbeatSummary(summary, pricingStats);
    tone = "scanning";
  } else if (scanner.running) {
    title = "Bot is running";
    note = buildHeartbeatSummary(summary, pricingStats);
    tone = "running";
  } else if (state.connected) {
    title = "Bot is paused";
    note = buildHeartbeatSummary(summary, pricingStats);
    tone = "paused";
  } else {
    title = "Bot connection is recovering";
    note = "The dashboard is waiting to reconnect to the local scanner process.";
    tone = "offline";
  }

  // A scan problem (for example FUT.GG refusing price requests) replaces the routine
  // summary: it is the one thing the user needs to read.
  const scanProblem = tone === "scanning" || tone === "running" || tone === "paused" ? scanner.lastError : null;

  heartbeatBanner.dataset.tone = tone;
  heartbeatBanner.dataset.problem = scanProblem ? "true" : "false";
  heartbeatTitle.textContent = scanProblem ? "The last scan had a problem" : title;
  heartbeatNote.textContent = scanProblem || note;
  heartbeatPhase.textContent = health.isStuck
    ? "Needs fix"
    : status === "scanning"
      ? formatScannerPhase(scanner.activePhase || "scanning")
      : scanner.running
        ? "Running"
        : state.connected
          ? "Paused"
          : "Reconnecting";
}

function updateScannerHealthUi(payload) {
  const health = getScannerHealth(payload);
  scannerHealthBadge.textContent = health.label;
  scannerHealthBadge.className = `heartbeat-health-badge tone-${health.tone}`;
  scannerHealthNote.textContent = state.fixingScanner
    ? "Trying a local scanner recovery now. Wait for the next completed cycle."
    : health.note;
  scannerFixButton.disabled = state.fixingScanner || !health.canFix;
  scannerFixButton.textContent = state.fixingScanner ? "Fixing..." : "Fix now";
}

function formatCandidateMetaLine(card, platform) {
  const parts = [];
  const position = String(card?.position ?? "").trim();
  // Number(null) is 0, so a missing rating has to be ruled out first.
  const hasGgRating = card?.ggRating !== null && card?.ggRating !== undefined && Number.isFinite(Number(card.ggRating));
  const ggRating = hasGgRating ? String(card.ggRating).trim() : "";
  const rarity = String(card?.rarity ?? "").trim();
  const platformLabel = String(platform ?? "--").trim() || "--";

  if (position) {
    parts.push(position);
  }

  if (ggRating) {
    parts.push(`GG ${ggRating}`);
  }

  if (rarity && parts.length < 2) {
    parts.push(rarity);
  }

  parts.push(platformLabel);
  return parts.join(" | ");
}

function renderCandidates(payload) {
  const activeFilters = describeActiveFilters(payload.config);
  const liveCandidates = Array.isArray(payload.liveCandidates) ? payload.liveCandidates : [];
  const freshLiveCount = payload.summary?.liveCandidates ?? 0;

  if (!liveCandidates.length) {
    liveNote.textContent = activeFilters
      ? `No live candidates for the current filters: ${activeFilters}.`
      : "No live candidates in the latest scan.";
    candidateGrid.innerHTML = `<article class="empty-state">The bot is running, but nothing currently clears the live edge, auction wall, freshness, and profit filters.${activeFilters ? ` Active momentum filters: ${escapeHtml(activeFilters)}.` : ""}</article>`;
    return;
  }

  if (freshLiveCount > 0) {
    liveNote.textContent = activeFilters
      ? `${freshLiveCount} fresh cards cleared the current rules | ${liveCandidates.length} still on the board | ${activeFilters}`
      : `${freshLiveCount} fresh cards cleared the current rules | ${liveCandidates.length} still on the board.`;
  } else {
    liveNote.textContent = activeFilters
      ? `No fresh clears in the latest scan | ${liveCandidates.length} earlier signals still on the board | ${activeFilters}`
      : `No fresh clears in the latest scan | ${liveCandidates.length} earlier signals still on the board.`;
  }

  candidateGrid.innerHTML = liveCandidates
    .map((card) => {
      const platform = String(card.platform || payload.config.platform || "--").toUpperCase();
      const signal = candidateSignal(card);
      const confidence = confidenceMeta(card.confidenceScore);

      return `
        <article class="candidate-card ${candidateTone(card)}">
          <div class="candidate-topline">
            <span class="rank-chip">#${card.shortlistRank ?? card.rank}</span>
            <div class="candidate-badges">
              <span class="confidence-chip tone-${confidence.tone}">${confidence.label}</span>
              <span class="status-chip ${signal.tone}">${signal.label}</span>
            </div>
          </div>
          <div class="candidate-main">
            <img class="candidate-image" src="${escapeHtml(card.imageSrc || "")}" alt="${escapeHtml(card.name)}">
            <div>
              <h3>${escapeHtml(card.name)}</h3>
              <p>${escapeHtml(formatCandidateMetaLine(card, platform))}</p>
            </div>
          </div>
          ${renderEaSearchHint(card.eaSearchHint)}
          <div class="candidate-insights">
            <div class="metric-grid">
              <div class="metric-live-bin"><span>Live BIN</span><strong>${formatCoins(card.currentPrice)}</strong></div>
              <div><span>Recent floor</span><strong>${formatCoins(card.lowestRecent)}</strong></div>
              <div><span>Auction Exit</span><strong>${formatCoins(card.liveAuctionExitPrice)}</strong></div>
              <div><span>Net After Tax</span><strong>${formatSignedCoins(card.conservativeNetProfit)}</strong></div>
              <div><span>Sales 60m</span><strong>${escapeHtml(card.salesLastHour)}</strong></div>
              <div><span>Wall</span><strong>${escapeHtml(card.liveAuctionCompetitiveListingCount ?? card.liveAuctionFloorClusterCount)}/${escapeHtml(card.liveAuctionListingCount)}</strong></div>
            </div>
            ${renderRecentSales(card.recentSales)}
          </div>
          <div class="candidate-footer">
            <span>24h avg ${formatCoins(card.average24h)}</span>
            <span>Tile snapshot ${formatCoins(card.tilePrice)}</span>
            <span>Momentum ${formatMomentum(card.momentumPercent)}</span>
            <span>Price age ${formatAge(card.priceAgeSeconds)}</span>
            <a href="${escapeHtml(card.href)}" target="_blank" rel="noreferrer">Open FUT.GG</a>
          </div>
        </article>
      `;
    })
    .join("");
}

function renderHistory(payload) {
  if (!payload.alertHistory.length) {
    historyList.innerHTML = `<article class="empty-state">Alert memory will build up as the bot runs.</article>`;
    return;
  }

  historyList.innerHTML = payload.alertHistory
    .slice(0, 8)
    .map(
      (alert) => `
        <article class="feed-item tone-muted">
          <div>
            <h3>${escapeHtml(alert.name)}</h3>
            <p>${formatCoins(alert.currentPrice)} live | net ${formatSignedCoins(alert.conservativeNetProfit)}</p>
          </div>
          <span>${escapeHtml(new Date(alert.detectedAt).toLocaleTimeString())}</span>
        </article>
      `,
    )
    .join("");
}

function renderReasonBadges(reasons) {
  return reasons
    .map((reason) => {
      const status = statusMetaForCard({ qualifies: false, rejectionReasons: [reason] });
      return `<span class="reason-badge tone-${status.tone}">${escapeHtml(status.label)}</span>`;
    })
    .join("");
}


function renderScanTable(payload) {
  scanTable.innerHTML = payload.scannedCards
    .map((card) => {
      const status = statusMetaForCard(card);

      return `
        <tr class="row-${status.tone}">
          <td>
            <div class="card-name-cell">
              <img src="${escapeHtml(card.imageSrc || "")}" alt="${escapeHtml(card.name)}">
              <div>
                <strong>${escapeHtml(card.name)}</strong>
                <span>${escapeHtml(card.position || "--")}</span>
              </div>
            </div>
          </td>
          <td>${formatMomentum(card.momentumPercent)}</td>
          <td>${formatCoins(card.tilePrice)}</td>
          <td>${formatCoins(card.currentPrice)}</td>
          <td>${formatCoins(card.liveAuctionExitPrice)}</td>
          <td>${formatCoins(card.average24h)}</td>
          <td>${formatSignedCoins(card.conservativeNetProfit)}</td>
          <td>${escapeHtml(card.liveAuctionCompetitiveListingCount ?? card.liveAuctionFloorClusterCount)}/${escapeHtml(card.liveAuctionListingCount)}</td>
          <td>${escapeHtml(card.salesLastHour)}</td>
          <td>${Number.isFinite(card.confidenceScore) ? escapeHtml(card.confidenceScore) : "--"}</td>
          <td><span class="status-chip ${status.tone}">${escapeHtml(status.label)}</span></td>
        </tr>
      `;
    })
    .join("");
}

function syncPositionChipUi() {
  for (const chip of positionChips) {
    const isActive = state.selectedPositions.has(chip.dataset.position);
    chip.classList.toggle("is-active", isActive);
    chip.setAttribute("aria-pressed", String(isActive));
  }
}

function setSelectedPositions(positions) {
  state.selectedPositions = new Set(splitCommaList(positions));
  syncPositionChipUi();
}

function syncRarityDropdownUi() {
  const selectedRarities = [...state.selectedRarities];
  rarityTriggerLabel.textContent = formatSelectionSummary(selectedRarities, "Any rarity", "rarities");
}

function setSelectedRarities(rarities) {
  state.selectedRarities = new Set(splitCommaList(rarities));
  syncRarityDropdownUi();
}

function renderRarityOptions(options = []) {
  const mergedOptions = [...new Set([...DEFAULT_RARITY_OPTIONS, ...splitCommaList(options), ...state.selectedRarities])].sort(
    (left, right) => left.localeCompare(right),
  );

  if (!mergedOptions.length) {
    rarityOptionList.innerHTML = `<p class="dropdown-empty">Rarity options will appear after the scanner loads the FUT.GG filter catalog.</p>`;
    syncRarityDropdownUi();
    return;
  }

  rarityOptionList.innerHTML = mergedOptions
    .map((rarity) => {
      const checked = state.selectedRarities.has(rarity);

      return `
        <label class="dropdown-option">
          <input type="checkbox" value="${escapeHtml(rarity)}" ${checked ? "checked" : ""}>
          <span>${escapeHtml(rarity)}</span>
        </label>
      `;
    })
    .join("");

  syncRarityDropdownUi();
}

function syncRarityDropdownLayout() {
  if (rarityPanel.hidden) {
    rarityDropdown.classList.remove("is-drop-up");
    rarityDropdown.style.removeProperty("--rarity-option-max-height");
    return;
  }

  const viewportPadding = 20;
  const panelGap = 8;
  const triggerRect = rarityTrigger.getBoundingClientRect();
  const spaceBelow = window.innerHeight - triggerRect.bottom - viewportPadding;
  const spaceAbove = triggerRect.top - viewportPadding;
  const shouldDropUp = spaceBelow < 260 && spaceAbove > spaceBelow;
  const availableSpace = Math.max(120, shouldDropUp ? spaceAbove - panelGap : spaceBelow - panelGap);
  const optionListHeight = Math.min(320, availableSpace);

  rarityDropdown.classList.toggle("is-drop-up", shouldDropUp);
  rarityDropdown.style.setProperty("--rarity-option-max-height", `${Math.round(optionListHeight)}px`);
}

function setRarityDropdownOpen(nextOpen) {
  rarityPanel.hidden = !nextOpen;
  rarityTrigger.setAttribute("aria-expanded", String(nextOpen));
  rarityDropdown.classList.toggle("is-open", nextOpen);

  if (nextOpen) {
    syncRarityDropdownLayout();
    return;
  }

  syncRarityDropdownLayout();
}

function fillSettingsForm(config) {
  if (!config) {
    return;
  }

  for (const [key, value] of Object.entries(config)) {
    const field = settingsForm.elements.namedItem(key);
    if (!field) {
      continue;
    }

    if (field.type === "checkbox") {
      field.checked = Boolean(value);
      continue;
    }

    if (key === "filterRarities") {
      continue;
    }

    if (key === "filterPositions") {
      continue;
    }

    field.value = value;
  }

  setSelectedPositions(config.filterPositions ?? []);
  setSelectedRarities(config.filterRarities ?? []);
}

function notificationsSupported() {
  return typeof window !== "undefined" && "Notification" in window;
}

function applyTheme(theme) {
  state.theme = theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = state.theme;
  themeToggle.checked = state.theme === "dark";
  writeStoredValue("futgg-price-bot:theme", state.theme);
}

function updateNotificationUi() {
  if (!notificationsSupported()) {
    notifyToggle.checked = false;
    notifyToggle.disabled = true;
    notificationStatus.textContent = "Desktop notifications are not available in this browser.";
    return;
  }

  const permission = Notification.permission;
  notifyToggle.disabled = false;
  notifyToggle.checked = state.notificationsEnabled && permission === "granted";

  if (permission === "denied") {
    notificationStatus.textContent = "Notifications are blocked in the browser. Allow them for this site to use alerts.";
    return;
  }

  if (state.notificationsEnabled && permission === "granted") {
    notificationStatus.textContent = "Desktop alerts are on. New live cards will pop a browser notification.";
    return;
  }

  notificationStatus.textContent = "Desktop alerts are off. Turn them on to get a browser popup for new cards.";
}

function updateSoundUi() {
  if (!soundSupported()) {
    soundToggle.checked = false;
    soundToggle.disabled = true;
    soundStatus.textContent = "Alert sound is not available in this browser.";
    return;
  }

  soundToggle.disabled = false;
  soundToggle.checked = state.soundEnabled;

  if (state.soundEnabled) {
    soundStatus.textContent = state.soundArmed
      ? "Alert sound is on. New live cards will play a ping in the dashboard."
      : "Alert sound is on. Click once in the dashboard if your browser blocks the first ping.";
    return;
  }

  soundStatus.textContent = "Alert sound is off. Turn it on to hear a ping for new live cards.";
}

function getAlertKey(alert, platform = "") {
  return [platform, alert.itemId || alert.href || alert.name || "unknown-card"].join(":");
}

function showNotificationForAlert(alert, platform = "") {
  if (!notificationsSupported() || !state.notificationsEnabled || Notification.permission !== "granted") {
    return;
  }

  const notification = new Notification(`New live card: ${alert.name}`, {
    body: `${formatCoins(alert.currentPrice)} live | exit ${formatCoins(alert.liveAuctionExitPrice)} | net ${formatSignedCoins(alert.conservativeNetProfit)}`,
    icon: alert.imageSrc || undefined,
    tag: getAlertKey(alert, platform),
  });

  notification.onclick = () => {
    openOrFocusDashboard();
    notification.close();
  };
}

function isFreshNotificationAlert(alert, payload = {}) {
  const detectedAtTimestamp = Date.parse(String(alert?.detectedAt ?? ""));

  if (!Number.isFinite(detectedAtTimestamp)) {
    return false;
  }

  const pollSeconds = Number.isFinite(payload?.config?.pollSeconds) ? payload.config.pollSeconds : 20;
  const freshnessWindowMs = Math.max(ALERT_NOTIFICATION_MAX_AGE_MS, pollSeconds * 3_000);
  return Date.now() - detectedAtTimestamp <= freshnessWindowMs;
}

function reconcileAlerts(payload, notifyNewAlerts) {
  const platform = String(payload.config?.platform || "").toLowerCase();
  const activeLiveCardKeys = new Set(
    [...(payload.liveCandidates ?? []), ...(payload.recentAlerts ?? [])].map((card) => getAlertKey(card, platform)),
  );

  state.seenAlertKeys = new Set([...state.seenAlertKeys].filter((key) => activeLiveCardKeys.has(key)));

  if (!notifyNewAlerts) {
    for (const key of activeLiveCardKeys) {
      state.seenAlertKeys.add(key);
    }

    return;
  }

  let playedSound = false;
  const notificationQueue = (payload.recentAlerts ?? []).filter((alert) => isFreshNotificationAlert(alert, payload));
  const queuedAlertKeys = new Set();

  for (const alert of notificationQueue) {
    const alertKey = getAlertKey(alert, platform);

    if (queuedAlertKeys.has(alertKey)) {
      continue;
    }

    queuedAlertKeys.add(alertKey);

    if (state.seenAlertKeys.has(alertKey)) {
      continue;
    }

    state.seenAlertKeys.add(alertKey);

    if (notifyNewAlerts) {
      showNotificationForAlert(alert, platform);
      if (!playedSound) {
        playAlertSound();
        playedSound = true;
      }
    }
  }
}

function updateHeader(payload) {
  const scanner = payload.scanner;
  const timing = getScannerTiming(payload);
  const streamFresh = streamLooksFresh();
  const nextRefreshAt = scanner.scheduledNextScanAt ?? scanner.nextRefreshAt;
  const sessionReminderRemainingMs = getSessionReminderRemainingMs();
  const countdown = nextRefreshAt
    ? `${Math.max(0, Math.ceil((Date.parse(nextRefreshAt) - Date.now()) / 1_000))}s`
    : "--s";
  const isRunning = scanner.running;
  const isBusy = scanner.status === "scanning";

  state.connected = streamFresh;
  demoPill.hidden = payload.app?.demo !== true;
  statusPill.textContent = streamFresh ? "Connected" : "Reconnecting";
  statusPill.className = `status-pill ${streamFresh ? "tone-positive" : "tone-danger"}`;
  countdownPill.textContent = countdown;
  countdownPill.className = `countdown-pill ${countdown !== "--s" && Number.parseInt(countdown, 10) <= 5 ? "is-soon" : ""}`;
  if (!Number.isFinite(state.sessionReminderEndsAt)) {
    sessionReminderPill.textContent = "7m timer idle";
    sessionReminderPill.className = "countdown-pill session-pill tone-muted";
  } else if (sessionReminderRemainingMs > 0) {
    const sessionTone = sessionReminderRemainingMs <= 60_000 ? "tone-warn" : "tone-cool";
    sessionReminderPill.textContent = `Stop timer ${formatClockCountdown(sessionReminderRemainingMs)}`;
    sessionReminderPill.className = `countdown-pill session-pill ${sessionTone}`;
  } else {
    sessionReminderPill.textContent = "Stop bot now";
    sessionReminderPill.className = "countdown-pill session-pill tone-danger";
  }
  startButton.disabled = state.shuttingDown || isRunning || isBusy;
  pauseButton.disabled = state.shuttingDown || !isRunning;
  scanNowButton.disabled = state.shuttingDown || isBusy;
  shutdownButton.disabled = state.shuttingDown || !streamFresh;
  heartbeatCycle.textContent = scanner.generatedAt ? `Cycle ${scanner.cycleNumber}` : "Cycle --";
  heartbeatRefresh.textContent =
    !streamFresh
      ? "Event stream reconnecting"
      : scanner.status === "scanning"
      ? "Refreshing now"
      : nextRefreshAt
        ? `Next refresh ${countdown}`
        : "Next refresh --";
  heartbeatDuration.textContent = timing.durationLabel;
  heartbeatDuration.className = `heartbeat-insight-pill ${timing.durationTone}`;
  heartbeatCompleted.textContent = timing.completedLabel;
  heartbeatCompleted.className = `heartbeat-insight-pill ${timing.completedTone}`;
  renderHeartbeat(payload);
  updateScannerHealthUi(payload);
}

function render(payload, options = {}) {
  const shouldNotify = state.hasHydrated && options.notifyNewAlerts === true;
  state.payload = payload;
  syncSessionReminderWithScanner(payload);
  maybeTriggerSessionReminder();
  reconcileAlerts(payload, shouldNotify);
  renderTrackedTerminal(payload);
  renderHeartbeat(payload);
  renderCandidates(payload);
  renderHistory(payload);
  renderScanTable(payload);
  fillSettingsForm(payload.config);
  renderRarityOptions(payload.filterCatalog?.rarities ?? []);
  updateHeader(payload);
  updateNotificationUi();
  updateSoundUi();
  state.hasHydrated = true;
}

function scheduleRender(payload, options = {}) {
  pendingRenderPayload = payload;
  pendingRenderOptions = {
    notifyNewAlerts: Boolean(pendingRenderOptions.notifyNewAlerts || options.notifyNewAlerts),
  };

  if (renderFramePending) {
    return;
  }

  renderFramePending = true;
  window.requestAnimationFrame(() => {
    renderFramePending = false;
    const nextPayload = pendingRenderPayload;
    const nextOptions = pendingRenderOptions;
    pendingRenderPayload = null;
    pendingRenderOptions = {};

    if (nextPayload) {
      render(nextPayload, nextOptions);
    }
  });
}

async function refreshStateSnapshot({ notifyNewAlerts = false } = {}) {
  if (stateRefreshInFlight) {
    return false;
  }

  stateRefreshInFlight = true;

  try {
    const response = await fetch("/api/state", { cache: "no-store" });

    if (!response.ok) {
      throw new Error(`State refresh failed with ${response.status}`);
    }

    const payload = await response.json();
    lastStateRefreshAt = Date.now();
    markEventStreamActivity();
    scheduleRender(payload, { notifyNewAlerts });
    return true;
  } catch (error) {
    if (!state.payload) {
      formFeedback.textContent = error instanceof Error ? error.message : String(error);
    }
    return false;
  } finally {
    stateRefreshInFlight = false;
  }
}

async function postJson(url, body = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorBody = await response.json().catch(() => ({}));
    throw new Error(errorBody.error || `Request failed with ${response.status}`);
  }

  return response.json().catch(() => ({}));
}

function readSettingsForm() {
  const formData = new FormData(settingsForm);
  const values = Object.fromEntries(formData.entries());

  values.requireBelowRecentFloor = settingsForm.elements.namedItem("requireBelowRecentFloor").checked;
  values.onlySpecialCards = settingsForm.elements.namedItem("onlySpecialCards").checked;
  values.onlyPrimaryPositions = settingsForm.elements.namedItem("onlyPrimaryPositions").checked;
  values.filterPositions = [...state.selectedPositions];
  values.filterRarities = [...state.selectedRarities];

  return values;
}

themeToggle.addEventListener("change", () => {
  applyTheme(themeToggle.checked ? "dark" : "light");
});

notifyToggle.addEventListener("change", async () => {
  if (!notificationsSupported()) {
    state.notificationsEnabled = false;
    writeStoredValue("futgg-price-bot:notifications-enabled", "false");
    updateNotificationUi();
    formFeedback.textContent = "This browser does not support notifications for the dashboard.";
    return;
  }

  if (!notifyToggle.checked) {
    state.notificationsEnabled = false;
    writeStoredValue("futgg-price-bot:notifications-enabled", "false");
    updateNotificationUi();
    formFeedback.textContent = "Desktop alerts turned off.";
    return;
  }

  if (Notification.permission === "denied") {
    state.notificationsEnabled = false;
    notifyToggle.checked = false;
    writeStoredValue("futgg-price-bot:notifications-enabled", "false");
    updateNotificationUi();
    formFeedback.textContent = "Browser notifications are blocked. Allow them for this site, then try again.";
    return;
  }

  let permission = Notification.permission;

  if (permission !== "granted") {
    permission = await Notification.requestPermission();
  }

  if (permission !== "granted") {
    state.notificationsEnabled = false;
    notifyToggle.checked = false;
    writeStoredValue("futgg-price-bot:notifications-enabled", "false");
    updateNotificationUi();
    formFeedback.textContent = "Notification permission was not granted.";
    return;
  }

  state.notificationsEnabled = true;
  writeStoredValue("futgg-price-bot:notifications-enabled", "true");
  updateNotificationUi();
  formFeedback.textContent = "Desktop alerts turned on.";
});

soundToggle.addEventListener("change", async () => {
  if (!soundSupported()) {
    state.soundEnabled = false;
    writeStoredValue("futgg-price-bot:alert-sound-enabled", "false");
    updateSoundUi();
    formFeedback.textContent = "This browser does not support dashboard alert sound.";
    return;
  }

  state.soundEnabled = soundToggle.checked;
  writeStoredValue("futgg-price-bot:alert-sound-enabled", state.soundEnabled ? "true" : "false");

  if (state.soundEnabled) {
    const unlocked = await unlockAlertAudio();
    const previewPlayed = await playAlertSound({ skipCooldown: true });
    formFeedback.textContent = unlocked || previewPlayed
      ? "Alert sound turned on."
      : "Alert sound is on, but this browser still needs one click in the dashboard before it can ping.";
  } else {
    formFeedback.textContent = "Alert sound turned off.";
  }

  updateSoundUi();
});

settingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  formFeedback.textContent = "Saving settings...";

  try {
    const payload = await postJson("/api/config", readSettingsForm());
    fillSettingsForm(payload.config);
    formFeedback.textContent = "Settings saved.";
  } catch (error) {
    formFeedback.textContent = error instanceof Error ? error.message : String(error);
  }
});

scanNowButton.addEventListener("click", async () => {
  formFeedback.textContent = "Running scan now...";

  try {
    await postJson("/api/scanner/run-now");
    formFeedback.textContent = "Scan requested.";
  } catch (error) {
    formFeedback.textContent = error instanceof Error ? error.message : String(error);
  }
});

shutdownButton.addEventListener("click", async () => {
  if (!state.payload || state.shuttingDown) {
    return;
  }

  state.shuttingDown = true;
  updateHeader(state.payload);
  formFeedback.textContent = "Shutting down local bot...";

  try {
    await postJson("/api/app/shutdown");
    clearSessionReminder();
    state.connected = false;
    formFeedback.textContent = "Bot shutdown requested. This dashboard will go offline until you start the bot again.";
    updateHeader(state.payload);
  } catch (error) {
    state.shuttingDown = false;
    if (state.payload) {
      updateHeader(state.payload);
    }
    formFeedback.textContent = error instanceof Error ? error.message : String(error);
  }
});

scannerFixButton.addEventListener("click", async () => {
  state.fixingScanner = true;
  if (state.payload) {
    updateScannerHealthUi(state.payload);
  }
  formFeedback.textContent = "Trying scanner recovery...";

  try {
    const payload = await postJson("/api/scanner/recover");
    if (payload?.state) {
      render(payload.state);
    }
    formFeedback.textContent = "Scanner recovery started. Waiting for the next completed cycle...";
  } catch (error) {
    formFeedback.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    state.fixingScanner = false;
    if (state.payload) {
      updateHeader(state.payload);
    }
  }
});

startButton.addEventListener("click", async () => {
  if (!state.payload) {
    return;
  }

  formFeedback.textContent = "Starting scanner...";

  try {
    const payload = await postJson("/api/scanner/start");
    startSessionReminder({ graceMs: SESSION_REMINDER_STARTUP_GRACE_MS });
    if (payload?.state) {
      render(payload.state);
    } else if (state.payload) {
      updateHeader(state.payload);
    }
    formFeedback.textContent = "Scanner started.";
  } catch (error) {
    formFeedback.textContent = error instanceof Error ? error.message : String(error);
  }
});

pauseButton.addEventListener("click", async () => {
  if (!state.payload) {
    return;
  }

  formFeedback.textContent = "Pausing scanner...";

  try {
    await postJson("/api/scanner/stop");
    clearSessionReminder();
    formFeedback.textContent = "Scanner paused.";
    if (state.payload) {
      updateHeader(state.payload);
    }
  } catch (error) {
    formFeedback.textContent = error instanceof Error ? error.message : String(error);
  }
});

positionChipGrid.addEventListener("click", (event) => {
  const chip = event.target.closest(".position-chip");

  if (!chip) {
    return;
  }

  const position = chip.dataset.position;

  if (!position) {
    return;
  }

  if (state.selectedPositions.has(position)) {
    state.selectedPositions.delete(position);
  } else {
    state.selectedPositions.add(position);
  }

  syncPositionChipUi();
});

rarityTrigger.addEventListener("click", () => {
  setRarityDropdownOpen(rarityPanel.hidden);
});

rarityClearButton.addEventListener("click", () => {
  state.selectedRarities.clear();
  renderRarityOptions(state.payload?.filterCatalog?.rarities ?? []);
});

rarityOptionList.addEventListener("change", (event) => {
  const input = event.target.closest('input[type="checkbox"]');

  if (!input) {
    return;
  }

  if (input.checked) {
    state.selectedRarities.add(input.value);
  } else {
    state.selectedRarities.delete(input.value);
  }

  syncRarityDropdownUi();
});

document.addEventListener("click", (event) => {
  if (!rarityDropdown.contains(event.target)) {
    setRarityDropdownOpen(false);
  }
});

window.addEventListener("resize", () => {
  if (!rarityPanel.hidden) {
    syncRarityDropdownLayout();
  }
});

window.addEventListener(
  "scroll",
  () => {
    if (!rarityPanel.hidden) {
      syncRarityDropdownLayout();
    }
  },
  { passive: true },
);

async function bootstrap() {
  applyTheme(state.theme);
  registerDashboardWindow();
  updateNotificationUi();
  updateSoundUi();

  window.addEventListener(
    "pointerdown",
    () => {
      if (state.soundEnabled) {
        unlockAlertAudio();
      }
    },
    { passive: true },
  );
  window.addEventListener("keydown", () => {
    if (state.soundEnabled) {
      unlockAlertAudio();
    }
  });
  window.addEventListener("focus", () => {
    if (state.soundEnabled) {
      unlockAlertAudio();
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (state.soundEnabled && document.visibilityState === "visible") {
      unlockAlertAudio();
    }
  });

  try {
    await refreshStateSnapshot();
  } catch (error) {
    formFeedback.textContent = error instanceof Error ? error.message : String(error);
  }

  const events = new EventSource("/events");

  events.onopen = () => {
    markEventStreamActivity();
    if (state.payload) {
      updateHeader(state.payload);
    }
  };

  events.onmessage = (event) => {
    markEventStreamActivity();
    scheduleRender(JSON.parse(event.data), { notifyNewAlerts: true });
  };

  events.onerror = () => {
    if (state.payload) {
      updateHeader(state.payload);
    }
    void refreshStateSnapshot();
  };

  window.setInterval(() => {
    state.connected = streamLooksFresh();
    if (!state.connected && Date.now() - lastStateRefreshAt >= STATE_FALLBACK_POLL_MS) {
      void refreshStateSnapshot();
    }
    if (state.payload) {
      syncSessionReminderWithScanner(state.payload);
    }
    maybeTriggerSessionReminder();
    if (state.payload) {
      updateHeader(state.payload);
    }
  }, 1_000);
}

bootstrap();
