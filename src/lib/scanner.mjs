// Scan loop: board -> prices -> scores -> dashboard state. All decisions live in
// board.mjs / parser.mjs / card-intel.mjs; this file only sequences them and owns
// the timers. The FUT.GG client is injected so the loop is testable offline.
import {
  ALERT_TRACKING_FETCH_LIMIT,
  buildDashboardCandidates,
  buildEaSearchHint,
  buildRecentAlerts,
  buildRejectedCards,
  createCandidatePresenceKey,
  createPricingSnapshotKey,
  evaluateAlertHistoryEntry,
  getRejectedPriceReuseWindowMs,
  mergeCandidatesByItemId,
  pruneRejectedPricingReuseCache,
  rankCandidates,
  scoreResolvedCandidate,
  selectAlertsToTrack,
  shouldReuseRejectedPricing,
  summarize,
  updateRejectedPricingReuseCache,
} from "./board.mjs";
import { createEmptyCardIntelStore, rankCardsForPricing, updateCardIntelStore } from "./card-intel.mjs";
import { publicConfig } from "./config.mjs";
import { createFutggClient, getPlayerRootUrlFromItemHref } from "./futgg-client.mjs";
import { formatCoins } from "./parser.mjs";

export * from "./board.mjs";

const ALERT_TRACKING_MIN_IDLE_WINDOW_MS = 12 * 1_000;
const ALERT_HISTORY_LIMIT = 120;
const ALERT_HISTORY_VISIBLE = 20;
const PRIORITY_QUEUE_DISPLAY_LIMIT = 12;
const MIN_DELAY_BETWEEN_SCANS_MS = 2_000;
const VERSION_CATALOG_CACHE_LIMIT = 500;

const isoNow = () => new Date().toISOString();
const errorMessage = (error) => (error instanceof Error ? error.message : String(error));

function mergeFilterCatalog({ ranked = [], rarityOptions = [], config }) {
  const rarities = [...rarityOptions, ...ranked.map((candidate) => candidate.rarity), ...(config?.filterRarities ?? [])];
  return { rarities: [...new Set(rarities.filter(Boolean))].sort((left, right) => left.localeCompare(right)) };
}

function buildPriorityQueue(cards, rankedByItemId = new Map(), updatedAt = null) {
  return cards.slice(0, PRIORITY_QUEUE_DISPLAY_LIMIT).map((card, index) => {
    const candidate = rankedByItemId.get(card.itemId);
    const failed = Boolean(candidate?.fetchError);

    return {
      order: index + 1,
      itemId: card.itemId ?? null,
      name: card.name ?? "Unknown card",
      tilePrice: card.tilePrice ?? null,
      fetchPriorityScore: card.fetchPriorityScore ?? null,
      historyConfidenceScore: card.historyConfidenceScore ?? null,
      historySeenCount: card.historySeenCount ?? 0,
      status: !candidate ? "queued" : candidate.qualifies ? "live" : failed ? "unresolved" : "scored",
      source: !candidate ? null : failed ? "failed" : candidate.currentPrice ? "priced" : null,
      currentPrice: candidate?.currentPrice ?? null,
      average24h: candidate?.average24h ?? null,
      confidenceScore: candidate?.confidenceScore ?? null,
      updatedAt,
    };
  });
}

export function createInitialAppState(config, alertHistory = []) {
  return {
    app: { title: "FUT.GG Price Bot", version: "0.2.0", startedAt: isoNow(), demo: Boolean(config.demo) },
    config: publicConfig(config),
    scanner: {
      running: false,
      status: "idle",
      activePhase: "idle",
      cycleNumber: 0,
      gameYear: null,
      generatedAt: null,
      scanStartedAt: null,
      lastProgressAt: null,
      lastCompletedAt: null,
      nextRefreshAt: null,
      scheduledNextScanAt: null,
      lastScanDurationMs: null,
      lastScanProfileMs: null,
      lastPricingStats: null,
      lastAlertTrackingStats: null,
      expectedPricingCount: 0,
      resolvedPricingCount: 0,
      trackedPlayers: [],
      priorityQueue: [],
      cardIntelUpdatedAt: null,
      lastError: null,
    },
    summary: summarize([]),
    filterCatalog: mergeFilterCatalog({ config }),
    liveCandidates: [],
    rejectedCards: [],
    scannedCards: [],
    recentAlerts: [],
    alertHistory: alertHistory.slice(0, ALERT_HISTORY_VISIBLE),
  };
}

export async function createScanner({ initialConfig, stateStore, client = createFutggClient() }) {
  let config = structuredClone(initialConfig);
  let timer = null;
  let running = false;
  let scanning = false;
  let scanToken = 0;
  let cycleNumber = 0;
  let lastDetectedAtMs = 0;
  let queuedImmediateScan = false;
  let pendingAlertTracking = false;
  let alertTrackingInFlight = false;
  let alertHistory = [];
  let cardIntelStore = createEmptyCardIntelStore();
  let activeLiveCandidateKeys = new Set();
  const seenRarities = new Set();
  const versionCatalogCache = new Map();
  const rejectedPricingCache = new Map();

  const patchState = (update) => stateStore.setState(update(stateStore.getState()));
  const patchScanner = (patch) => patchState((current) => ({ ...current, scanner: { ...current.scanner, ...patch } }));
  const enterPhase = (activePhase, patch = {}) => patchScanner({ activePhase, lastProgressAt: isoNow(), ...patch });

  function clearTimer() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function scheduleNextScan(delayMs = config.pollSeconds * 1_000) {
    if (!running) {
      return;
    }

    clearTimer();
    const waitMs = Math.max(0, Math.round(delayMs));
    const nextRefreshAt = new Date(Date.now() + waitMs).toISOString();
    patchScanner({
      status: scanning ? "scanning" : "running",
      activePhase: "waiting",
      running: true,
      nextRefreshAt,
      scheduledNextScanAt: nextRefreshAt,
    });
    timer = setTimeout(() => {
      timer = null;
      void scanNow();
    }, waitMs);
  }

  // Reuses still-valid rejections, then prices everything else in one parallel burst.
  async function priceCards(cards, { allowRejectedReuse = true } = {}) {
    const startedAt = Date.now();
    const reuseWindowMs = getRejectedPriceReuseWindowMs(config.pollSeconds);
    const pricingByItemId = {};

    for (const card of allowRejectedReuse ? cards : []) {
      const cacheEntry = rejectedPricingCache.get(createPricingSnapshotKey(card, config.platform));

      if (shouldReuseRejectedPricing(cacheEntry, card, config.platform, { nowTimestamp: startedAt, reuseWindowMs })) {
        pricingByItemId[card.itemId] = {
          ok: true,
          cached: true,
          cachedAt: cacheEntry.cachedAt,
          data: structuredClone(cacheEntry.pricing),
        };
      }
    }

    const cachedCount = Object.keys(pricingByItemId).length;
    const apiCards = cards.filter((card) => !pricingByItemId[card.itemId]);
    let fetched = {};

    try {
      fetched = apiCards.length
        ? await client.fetchPricing(apiCards, config.platform, { concurrency: config.concurrency })
        : {};
    } catch (error) {
      const failure = { ok: false, error: `FUT.GG price request failed. ${errorMessage(error)}` };
      fetched = Object.fromEntries(apiCards.map((card) => [card.itemId, failure]));
    }

    Object.assign(pricingByItemId, fetched);
    const apiOk = apiCards.filter((card) => pricingByItemId[card.itemId]?.ok).length;
    const durationMs = Date.now() - startedAt;

    return {
      pricingByItemId,
      stats: {
        requested: cards.length,
        cachedRejectedReused: cachedCount,
        apiOk,
        apiFailed: apiCards.length - apiOk,
        apiBlocked: apiCards.filter((card) => pricingByItemId[card.itemId]?.blocked).length,
        apiDurationMs: durationMs,
        totalDurationMs: durationMs,
        // The slow player-page fallback is gone; the dashboard still reads these.
        fallbackLimit: 0,
        fallbackAttempted: 0,
        fallbackOk: 0,
        fallbackFailed: 0,
        fallbackSkipped: 0,
        fallbackDurationMs: 0,
      },
    };
  }

  function recordAlerts(alerts) {
    if (alerts.length) {
      alertHistory = [...alerts, ...alertHistory].slice(0, ALERT_HISTORY_LIMIT);
    }
  }

  async function enrichEaSearchHints(cards) {
    const uncached = new Map();

    for (const card of cards) {
      const rootUrl = getPlayerRootUrlFromItemHref(card.href);

      if (rootUrl && !versionCatalogCache.has(rootUrl)) {
        uncached.set(rootUrl, card);
      }
    }

    if (versionCatalogCache.size + uncached.size > VERSION_CATALOG_CACHE_LIMIT) {
      versionCatalogCache.clear();
    }

    await Promise.all(
      [...uncached].map(async ([rootUrl, card]) => {
        const catalog = await client.fetchVersionCatalog(card).catch((error) => ({ ok: false, error: errorMessage(error) }));
        versionCatalogCache.set(rootUrl, catalog);
      }),
    );

    return cards.map((card) => ({
      ...card,
      eaSearchHint: buildEaSearchHint(card, versionCatalogCache.get(getPlayerRootUrlFromItemHref(card.href)) ?? null),
    }));
  }

  async function publishEaSearchHints(token, detectedAt, liveCandidates, recentAlerts) {
    const startedAt = Date.now();
    const enriched = await enrichEaSearchHints(liveCandidates);

    if (token !== scanToken || stateStore.getState().scanner.generatedAt !== detectedAt) {
      return;
    }

    patchState((current) => ({
      ...current,
      scanner: {
        ...current.scanner,
        lastProgressAt: isoNow(),
        lastScanProfileMs: { ...current.scanner.lastScanProfileMs, eaSearchHints: Date.now() - startedAt },
      },
      liveCandidates: mergeCandidatesByItemId(current.liveCandidates, enriched),
      recentAlerts: mergeCandidatesByItemId(recentAlerts, enriched),
    }));
  }

  async function runPendingAlertTracking(nextDelayMs, pricingByItemId) {
    const due =
      pendingAlertTracking &&
      !alertTrackingInFlight &&
      alertHistory.length > 0 &&
      nextDelayMs >= ALERT_TRACKING_MIN_IDLE_WINDOW_MS;

    if (!due) {
      return;
    }

    alertTrackingInFlight = true;
    pendingAlertTracking = false;

    try {
      const alertsToTrack = selectAlertsToTrack(alertHistory);
      const cardsToFetch = alertsToTrack
        .filter((alert) => alert.itemId && alert.href && !pricingByItemId[alert.itemId])
        .slice(0, ALERT_TRACKING_FETCH_LIMIT);
      const tracked = await priceCards(cardsToFetch, { allowRejectedReuse: false });
      const trackingPricing = { ...pricingByItemId, ...tracked.pricingByItemId };
      const trackedAlertKeys = new Set(alertsToTrack.map((alert) => alert.alertKey));
      const checkedAt = Date.now();

      alertHistory = alertHistory.map((alert) =>
        trackedAlertKeys.has(alert.alertKey)
          ? evaluateAlertHistoryEntry(alert, trackingPricing[alert.itemId], checkedAt)
          : alert,
      );
      patchState((current) => ({
        ...current,
        scanner: { ...current.scanner, lastAlertTrackingStats: { ...tracked.stats, completedAt: isoNow() } },
        alertHistory: alertHistory.slice(0, ALERT_HISTORY_VISIBLE),
      }));
    } catch (error) {
      pendingAlertTracking = true;
      patchScanner({ lastAlertTrackingStats: { error: errorMessage(error), completedAt: isoNow() } });
    } finally {
      alertTrackingInFlight = false;
    }
  }

  async function scanNow() {
    if (scanning) {
      queuedImmediateScan = true;
      return stateStore.getState();
    }

    const token = (scanToken += 1);
    const startedAt = Date.now();
    const scanStartedAt = new Date(startedAt).toISOString();
    const stale = () => token !== scanToken;
    scanning = true;
    clearTimer();
    pruneRejectedPricingReuseCache(rejectedPricingCache, startedAt, getRejectedPriceReuseWindowMs(config.pollSeconds));

    patchState((current) => ({
      ...current,
      config: publicConfig(config),
      scanner: {
        ...current.scanner,
        running,
        status: "scanning",
        activePhase: "loading-board",
        scanStartedAt,
        lastProgressAt: scanStartedAt,
        nextRefreshAt: null,
        scheduledNextScanAt: null,
        expectedPricingCount: 0,
        resolvedPricingCount: 0,
        priorityQueue: [],
        lastError: null,
      },
    }));

    try {
      const board = await client.listMomentumCards(config);
      const momentumMs = Date.now() - startedAt;

      if (stale()) {
        return stateStore.getState();
      }

      board.rarities.forEach((rarity) => seenRarities.add(rarity));
      const prioritizedCards = rankCardsForPricing(board.cards, { platform: config.platform, intelStore: cardIntelStore });
      enterPhase("pricing-api", {
        gameYear: board.gameYear,
        expectedPricingCount: prioritizedCards.length,
        priorityQueue: buildPriorityQueue(prioritizedCards),
      });

      const { pricingByItemId, stats: pricingStats } = await priceCards(prioritizedCards);

      if (stale()) {
        return stateStore.getState();
      }

      const scoringStartedAt = Date.now();
      const scoredCards = prioritizedCards.map((card) =>
        scoreResolvedCandidate(card, pricingByItemId[card.itemId], config, cardIntelStore, scoringStartedAt),
      );
      // Strictly increasing, so a scan's timestamp identifies it and alert keys never collide.
      lastDetectedAtMs = Math.max(scoringStartedAt, lastDetectedAtMs + 1);
      const detectedAt = new Date(lastDetectedAtMs).toISOString();
      const ranked = rankCandidates(scoredCards);

      updateRejectedPricingReuseCache(rejectedPricingCache, scoredCards, config.platform, detectedAt);
      cardIntelStore = updateCardIntelStore(cardIntelStore, ranked, { platform: config.platform, now: detectedAt });

      const latestLiveCandidates = ranked.filter((candidate) => candidate.qualifies).slice(0, config.topResults);
      const recentAlerts = buildRecentAlerts({
        liveCandidates: latestLiveCandidates,
        priorLiveCandidateKeys: activeLiveCandidateKeys,
        platform: config.platform,
        detectedAt,
      });
      activeLiveCandidateKeys = new Set(
        latestLiveCandidates.map((candidate) => createCandidatePresenceKey(candidate, config.platform)),
      );
      recordAlerts(recentAlerts);

      cycleNumber += 1;
      pendingAlertTracking ||= cycleNumber % config.alertTrackingIntervalCycles === 0;
      const duration = Date.now() - startedAt;
      const nextDelayMs = Math.max(MIN_DELAY_BETWEEN_SCANS_MS, config.pollSeconds * 1_000 - duration);
      const resolvedPricingCount = ranked.filter((candidate) => !candidate.fetchError).length;
      const everyPriceBlocked = pricingStats.apiBlocked > 0 && resolvedPricingCount === 0;
      scanning = false;

      patchState((current) => ({
        ...current,
        config: publicConfig(config),
        filterCatalog: mergeFilterCatalog({ ranked, rarityOptions: [...seenRarities], config }),
        scanner: {
          ...current.scanner,
          running,
          status: running ? "running" : "paused",
          activePhase: running ? "waiting" : "paused",
          cycleNumber,
          gameYear: board.gameYear,
          generatedAt: detectedAt,
          lastCompletedAt: detectedAt,
          lastProgressAt: detectedAt,
          nextRefreshAt: null,
          scheduledNextScanAt: null,
          lastScanDurationMs: duration,
          lastScanProfileMs: {
            momentum: momentumMs,
            pricing: pricingStats.totalDurationMs,
            scoring: Date.now() - scoringStartedAt,
            hotPath: duration,
            total: duration,
          },
          lastPricingStats: pricingStats,
          lastAlertTrackingStats: null,
          expectedPricingCount: prioritizedCards.length,
          resolvedPricingCount,
          trackedPlayers: [],
          priorityQueue: buildPriorityQueue(
            prioritizedCards,
            new Map(ranked.map((candidate) => [candidate.itemId, candidate])),
            detectedAt,
          ),
          cardIntelUpdatedAt: cardIntelStore.updatedAt,
          lastError: everyPriceBlocked
            ? Object.values(pricingByItemId).find((result) => result.blocked).error
            : null,
        },
        summary: summarize(ranked),
        liveCandidates: buildDashboardCandidates({
          previousCandidates: current.liveCandidates,
          latestLiveCandidates,
          rankedCandidates: ranked,
          platform: config.platform,
          now: detectedAt,
          maxCandidates: config.topResults,
        }),
        rejectedCards: buildRejectedCards(ranked),
        scannedCards: ranked,
        recentAlerts,
        alertHistory: alertHistory.slice(0, ALERT_HISTORY_VISIBLE),
      }));

      scheduleNextScan(nextDelayMs);

      if (latestLiveCandidates.length) {
        void publishEaSearchHints(token, detectedAt, latestLiveCandidates, recentAlerts).catch(() => {});
      }

      void runPendingAlertTracking(nextDelayMs, pricingByItemId);
    } catch (error) {
      if (stale()) {
        return stateStore.getState();
      }

      scanning = false;
      patchScanner({
        running,
        status: running ? "running" : "paused",
        activePhase: "error",
        nextRefreshAt: null,
        scheduledNextScanAt: null,
        lastProgressAt: isoNow(),
        lastError: errorMessage(error),
      });
      scheduleNextScan();
    }

    if (queuedImmediateScan && !stale()) {
      queuedImmediateScan = false;
      return scanNow();
    }

    return stateStore.getState();
  }

  function halt() {
    running = false;
    queuedImmediateScan = false;
    clearTimer();
  }

  return {
    getConfig: () => structuredClone(config),
    getAlertHistory: () => structuredClone(alertHistory),
    runNow: scanNow,

    async start() {
      if (!running) {
        running = true;
        await scanNow();
      }

      return stateStore.getState();
    },

    async stop() {
      halt();
      patchScanner({
        running: false,
        status: scanning ? "scanning" : "paused",
        ...(scanning ? {} : { activePhase: "paused" }),
        nextRefreshAt: null,
        scheduledNextScanAt: null,
      });
      return stateStore.getState();
    },

    async updateConfig(nextConfig) {
      config = structuredClone(nextConfig);
      patchState((current) => ({
        ...current,
        config: publicConfig(config),
        filterCatalog: mergeFilterCatalog({
          ranked: current.scannedCards,
          rarityOptions: current.filterCatalog?.rarities ?? [],
          config,
        }),
      }));

      if (running && !scanning) {
        scheduleNextScan();
      }

      return stateStore.getState();
    },

    // Abandons whatever scan is in flight (its result is discarded) and starts clean.
    async recover() {
      halt();
      scanToken += 1;
      scanning = false;
      activeLiveCandidateKeys = new Set();
      patchScanner({
        running: false,
        status: "paused",
        activePhase: "paused",
        nextRefreshAt: null,
        scheduledNextScanAt: null,
        scanStartedAt: null,
        lastProgressAt: isoNow(),
        resolvedPricingCount: 0,
        expectedPricingCount: 0,
        priorityQueue: [],
        lastError: null,
      });
      running = true;
      await scanNow();
      return stateStore.getState();
    },

    async close() {
      await this.stop();
    },

    summarizeForConsole() {
      const current = stateStore.getState();
      const { lastError, lastScanProfileMs: profile, lastPricingStats: pricing } = current.scanner;
      const headline = current.liveCandidates
        .map(
          (candidate) =>
            `${candidate.shortlistRank}. ${candidate.name} | live ${formatCoins(candidate.currentPrice)} | exit ${formatCoins(candidate.liveAuctionExitPrice)} | net ${formatCoins(candidate.conservativeNetProfit)}`,
        )
        .join("\n");

      if (headline) {
        return headline;
      }

      return [
        lastError ? `Scan problem: ${lastError}` : "No live candidates right now.",
        [
          `FC ${current.scanner.gameYear ?? "?"}`,
          `${current.summary.scanned} scanned`,
          `${current.rejectedCards.length} market rejects`,
          `${current.summary.unresolvedPriceChecks} unresolved`,
          `board ${profile?.momentum ?? "--"}ms`,
          `pricing ${profile?.pricing ?? "--"}ms`,
          `api ${pricing?.apiOk ?? 0}/${pricing?.requested ?? 0}`,
        ].join(" | "),
      ].join("\n");
    },
  };
}
