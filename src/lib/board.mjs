// Pure decision logic for the dashboard: scoring glue, the live board, alerts and
// the short-lived rejection cache. No I/O and no clocks other than the ones passed in,
// so everything here is covered by property tests (see docs/invariants.md).
import { computeCandidateConfidenceScore, getCardIntelEntry } from "./card-intel.mjs";
import { getPlayerNameFromItemHref } from "./futgg-client.mjs";
import { formatCoins, parseTimestamp, scoreCandidate } from "./parser.mjs";

export const ALERT_TRACKING_WINDOW_MS = 2 * 60 * 60 * 1_000;
export const ALERT_TRACKING_FETCH_LIMIT = 6;
const ALERT_STALL_AGE_MS = 45 * 60 * 1_000;
const ALERT_NEAR_EXPIRY_MS = 10 * 60 * 1_000;
const ALERT_SALE_MATCH_RATIO = 1.02;
const DASHBOARD_CANDIDATE_RETENTION_MS = 3 * 60 * 1_000;
const REJECTED_PRICE_REUSE_MIN_WINDOW_MS = 30 * 1_000;
const REJECTED_PRICE_REUSE_WINDOW_MULTIPLIER = 1.5;
const RESOLVED_ALERT_STATUSES = new Set(["sold", "stalled", "expired", "unclear", "fetch-error"]);
const BASE_CARD_RARITY_KEYS = new Set([
  "common",
  "bronze common",
  "bronze rare",
  "gold common",
  "gold rare",
  "non rare",
  "rare",
  "silver common",
  "silver rare",
]);
const REUSABLE_REJECTION_REASONS = new Set([
  "auction-wall",
  "edge-too-small",
  "insufficient-sales",
  "low-liquidity",
  "profit-after-tax-too-low",
  "rebounded-above-floor",
]);

const identityOf = (card) => card.itemId || card.href || card.name;
const saleTimestamp = (sale) => parseTimestamp(sale.soldDate ?? sale.timeSold);
const hasReusableReason = (reasons) => Boolean(reasons?.some((reason) => REUSABLE_REJECTION_REASONS.has(reason)));

function normalizeSearchKey(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function isBaseCardRarity(rarity) {
  const key = normalizeSearchKey(rarity);
  return key ? BASE_CARD_RARITY_KEYS.has(key) : false;
}

// ---------------------------------------------------------------------------
// Rejected-price reuse: a card rejected for a stable market reason is not
// re-fetched while its board snapshot (price + momentum) is unchanged.
// ---------------------------------------------------------------------------

export function getRejectedPriceReuseWindowMs(pollSeconds) {
  return Math.max(
    REJECTED_PRICE_REUSE_MIN_WINDOW_MS,
    Math.round((Number.isFinite(pollSeconds) ? pollSeconds : 20) * 1_000 * REJECTED_PRICE_REUSE_WINDOW_MULTIPLIER),
  );
}

export function createPricingSnapshotKey(card, platform = "") {
  const identity = identityOf(card);

  if (!identity || !Number.isFinite(card.tilePrice)) {
    return null;
  }

  const momentumToken = Number.isFinite(card.momentumPercent) ? Number(card.momentumPercent.toFixed(1)) : "na";
  return [platform, identity, Math.round(card.tilePrice), momentumToken].join(":");
}

export function shouldReuseRejectedPricing(cacheEntry, card, platform = "", options = {}) {
  const { nowTimestamp = Date.now(), reuseWindowMs = REJECTED_PRICE_REUSE_MIN_WINDOW_MS } = options;

  if (!cacheEntry?.pricing || cacheEntry.qualifies || cacheEntry.fetchError) {
    return false;
  }

  if (!hasReusableReason(cacheEntry.rejectionReasons)) {
    return false;
  }

  const snapshotKey = createPricingSnapshotKey(card, platform);
  const cachedAtTimestamp = parseTimestamp(cacheEntry.cachedAt);

  if (!snapshotKey || cacheEntry.snapshotKey !== snapshotKey || cachedAtTimestamp === null) {
    return false;
  }

  return nowTimestamp - cachedAtTimestamp <= reuseWindowMs;
}

export function updateRejectedPricingReuseCache(cache, candidates, platform, cachedAt) {
  for (const candidate of candidates) {
    const snapshotKey = createPricingSnapshotKey(candidate, platform);

    if (!snapshotKey) {
      continue;
    }

    const reusable =
      !candidate.qualifies &&
      !candidate.fetchError &&
      Number.isFinite(candidate.currentPrice) &&
      hasReusableReason(candidate.rejectionReasons);

    if (!reusable) {
      cache.delete(snapshotKey);
      continue;
    }

    cache.set(snapshotKey, {
      snapshotKey,
      cachedAt,
      qualifies: false,
      fetchError: null,
      rejectionReasons: candidate.rejectionReasons,
      pricing: {
        currentPrice: candidate.currentPrice,
        updatedAt: candidate.updatedAt ?? null,
        recentSales: candidate.recentSales ?? [],
        liveAuctions: candidate.liveAuctions ?? [],
      },
    });
  }
}

export function pruneRejectedPricingReuseCache(cache, nowTimestamp, reuseWindowMs) {
  for (const [cacheKey, cacheEntry] of cache.entries()) {
    const cachedAtTimestamp = parseTimestamp(cacheEntry.cachedAt);

    if (cachedAtTimestamp === null || nowTimestamp - cachedAtTimestamp > reuseWindowMs) {
      cache.delete(cacheKey);
    }
  }
}

// ---------------------------------------------------------------------------
// Scoring glue and ranking
// ---------------------------------------------------------------------------

export function scoreResolvedCandidate(card, pricingResult, config, intelStore, nowTimestamp = Date.now()) {
  const intelEntry = getCardIntelEntry(intelStore, card, config.platform);
  const unscored = {
    conservativeNetProfit: null,
    liveAuctionExitPrice: null,
    liveAuctionFloorClusterCount: 0,
    priceAgeSeconds: null,
    salesLastHour: 0,
    average24h: null,
    qualifies: false,
    qualifiesOnEdge: false,
  };

  if (!pricingResult?.ok) {
    return {
      ...card,
      ...unscored,
      currentPrice: null,
      updatedAt: null,
      recentSales: [],
      liveAuctions: [],
      liveAuctionListingCount: 0,
      rejectionReasons: ["fetch-error"],
      fetchError: pricingResult?.error ?? `Missing pricing response for ${card.itemId}.`,
      fetchDeferred: Boolean(pricingResult?.deferred),
      confidenceScore: card.historyConfidenceScore ?? 0,
    };
  }

  const pricing = pricingResult.data;
  const scored = scoreCandidate(card, pricing, { ...config, nowTimestamp }) ?? {
    ...card,
    ...unscored,
    currentPrice: pricing.currentPrice,
    updatedAt: pricing.updatedAt,
    recentSales: pricing.recentSales,
    liveAuctions: pricing.liveAuctions,
    liveAuctionListingCount: pricing.liveAuctions.length,
    rejectionReasons: ["insufficient-sales"],
  };

  return { ...scored, confidenceScore: computeCandidateConfidenceScore(scored, intelEntry) };
}

export function rankCandidates(candidates) {
  const ranked = [...candidates].sort((left, right) => {
    for (const flag of ["qualifies", "belowRecentFloor", "belowAllRecentSales"]) {
      if (Boolean(left[flag]) !== Boolean(right[flag])) {
        return Number(Boolean(right[flag])) - Number(Boolean(left[flag]));
      }
    }

    if (left.conservativeNetProfit !== right.conservativeNetProfit) {
      return (right.conservativeNetProfit ?? -Infinity) - (left.conservativeNetProfit ?? -Infinity);
    }

    return (right.edgeCoins ?? -Infinity) - (left.edgeCoins ?? -Infinity);
  });

  return ranked.map((candidate, index) => ({ ...candidate, rank: index + 1 }));
}

export function summarize(candidates) {
  const count = (predicate) => candidates.filter(predicate).length;
  const rejectedFor = (reason) => count((candidate) => candidate.rejectionReasons?.includes(reason));

  return {
    scanned: candidates.length,
    liveCandidates: count((candidate) => candidate.qualifies),
    auctionWallCards: rejectedFor("auction-wall"),
    reboundedSkipped: rejectedFor("rebounded-above-floor"),
    lowLiquiditySkipped: rejectedFor("low-liquidity"),
    stalePriceSkipped: rejectedFor("stale-price"),
    lowProfitSkipped: rejectedFor("profit-after-tax-too-low"),
    unresolvedPriceChecks: count((candidate) => Boolean(candidate.fetchError)),
    freshPriceShare: candidates.length
      ? Math.round((count((candidate) => candidate.priceIsFresh) / candidates.length) * 100)
      : 0,
  };
}

export function buildRejectedCards(candidates) {
  return candidates
    .filter((candidate) => !candidate.qualifies && !candidate.fetchError && candidate.rejectionReasons.length > 0)
    .slice(0, 12);
}

export function mergeCandidatesByItemId(sourceCandidates, nextCandidates) {
  const nextByItemId = new Map(nextCandidates.map((candidate) => [candidate.itemId, candidate]));

  return sourceCandidates.map((candidate) => {
    const replacement = nextByItemId.get(candidate.itemId);
    return replacement ? { ...candidate, ...replacement } : candidate;
  });
}

// ---------------------------------------------------------------------------
// Live board: fixed slots so cards do not jump around between scans
// ---------------------------------------------------------------------------

export function createCandidatePresenceKey(candidate, platform = "") {
  return [platform, identityOf(candidate)].join(":");
}

export function buildDashboardCandidates({
  previousCandidates = [],
  latestLiveCandidates = [],
  rankedCandidates = [],
  platform = "",
  now = new Date().toISOString(),
  maxCandidates = 6,
  retentionMs = DASHBOARD_CANDIDATE_RETENTION_MS,
}) {
  const nowTimestamp = parseTimestamp(now) ?? Date.now();
  const keyOf = (candidate) => createCandidatePresenceKey(candidate, platform);
  const lastSeenOf = (candidate) =>
    parseTimestamp(candidate.lastSeenLiveAt ?? candidate.detectedAt ?? candidate.updatedAt);
  const previousWithSlots = previousCandidates.map((candidate, index) => ({
    ...candidate,
    boardSlot:
      Number.isFinite(candidate?.boardSlot) && candidate.boardSlot >= 0 ? Math.round(candidate.boardSlot) : index,
  }));
  const previousByKey = new Map(previousWithSlots.map((candidate) => [keyOf(candidate), candidate]));
  const rankedByKey = new Map(rankedCandidates.map((candidate) => [keyOf(candidate), candidate]));
  const slots = Array.from({ length: maxCandidates }, () => null);
  const liveKeys = new Set();
  const pendingLive = [];
  const stillQualifying = [];
  const holding = [];

  function placeIntoSlot(candidate, preferredSlot) {
    const slot = Number.isFinite(preferredSlot) ? Math.round(preferredSlot) : -1;

    if (slot < 0 || slot >= maxCandidates || slots[slot]) {
      return false;
    }

    slots[slot] = candidate;
    return true;
  }

  function claimNextFreeSlot(candidate) {
    return placeIntoSlot(candidate, slots.indexOf(null));
  }

  function keepLive(previousCandidate, freshCandidate) {
    const merged = {
      ...previousCandidate,
      ...freshCandidate,
      boardStatus: "live",
      detectedAt: previousCandidate?.detectedAt ?? now,
      lastSeenLiveAt: now,
    };

    if (!placeIntoSlot(merged, previousCandidate?.boardSlot)) {
      pendingLive.push(merged);
    }
  }

  for (const candidate of latestLiveCandidates) {
    const candidateKey = keyOf(candidate);

    // A card can only hold one slot, even if the input repeats it.
    if (liveKeys.has(candidateKey)) {
      continue;
    }

    liveKeys.add(candidateKey);
    keepLive(previousByKey.get(candidateKey), candidate);
  }

  for (const previousCandidate of previousWithSlots) {
    const candidateKey = keyOf(previousCandidate);

    if (liveKeys.has(candidateKey)) {
      continue;
    }

    liveKeys.add(candidateKey);
    const rescored = rankedByKey.get(candidateKey);

    // Still a buy, but no longer in the top list: it may stay only if there is room.
    if (rescored?.qualifies) {
      stillQualifying.push([previousCandidate, rescored]);
      continue;
    }

    // A successful re-check that no longer qualifies removes the card at once.
    if (rescored && !rescored.fetchError) {
      continue;
    }

    // Not re-checked (or the check failed): hold it, but only for a short while.
    const lastSeenTimestamp = lastSeenOf(previousCandidate);

    if (lastSeenTimestamp !== null && nowTimestamp - lastSeenTimestamp <= retentionMs) {
      holding.push({ ...previousCandidate, boardStatus: "holding" });
    }
  }

  // Every card in the latest top list gets a slot before an older, lower-ranked
  // card may keep one: a card that just raised an alert must be visible.
  let spareSlots = slots.filter((slot) => slot === null).length - pendingLive.length;

  for (const [previousCandidate, rescored] of stillQualifying) {
    if (spareSlots > 0 && Number.isFinite(previousCandidate.boardSlot) && !slots[previousCandidate.boardSlot]) {
      keepLive(previousCandidate, rescored);
      spareSlots -= 1;
    }
  }

  pendingLive
    .sort(
      (left, right) =>
        (left.rank ?? Infinity) - (right.rank ?? Infinity) ||
        (right.conservativeNetProfit ?? -Infinity) - (left.conservativeNetProfit ?? -Infinity) ||
        (right.edgeCoins ?? -Infinity) - (left.edgeCoins ?? -Infinity),
    )
    .forEach(claimNextFreeSlot);

  holding
    .sort(
      (left, right) => left.boardSlot - right.boardSlot || (lastSeenOf(right) ?? 0) - (lastSeenOf(left) ?? 0),
    )
    .forEach((candidate) => placeIntoSlot(candidate, candidate.boardSlot) || claimNextFreeSlot(candidate));

  return slots
    .filter(Boolean)
    .map((candidate, index) => ({ ...candidate, boardSlot: index, shortlistRank: index + 1 }));
}

// ---------------------------------------------------------------------------
// Alerts: raised once when a card enters the board, then tracked to an outcome
// ---------------------------------------------------------------------------

export function buildRecentAlerts({ liveCandidates, priorLiveCandidateKeys, platform, detectedAt = new Date().toISOString() }) {
  return liveCandidates
    .filter((candidate) => !priorLiveCandidateKeys.has(createCandidatePresenceKey(candidate, platform)))
    .map((candidate) => ({
      ...candidate,
      platform,
      alertKey: `${createCandidatePresenceKey(candidate, platform)}:${detectedAt}`,
      detectedAt,
      trackingStatus: "pending",
      trackingNote: "Waiting for follow-up sales and live-auction evidence.",
      trackingResolvedAt: null,
      trackingLastCheckedAt: null,
      postAlertSalesCount: 0,
      matchingSalesCount: 0,
      firstMatchedSaleAt: null,
      firstMatchedSalePrice: null,
      lastObservedLiveFloor: null,
      lastObservedNearExpiryFloor: null,
    }));
}

export function isResolvedAlertStatus(status) {
  return RESOLVED_ALERT_STATUSES.has(status);
}

function minFinite(values) {
  const finiteValues = values.filter(Number.isFinite);
  return finiteValues.length ? Math.min(...finiteValues) : null;
}

export function evaluateAlertHistoryEntry(alert, pricingResult, nowTimestamp = Date.now()) {
  const detectedTimestamp = parseTimestamp(alert.detectedAt);
  const checkedAt = new Date(nowTimestamp).toISOString();
  const ageMilliseconds = detectedTimestamp === null ? 0 : Math.max(0, nowTimestamp - detectedTimestamp);
  const windowExpired = ageMilliseconds >= ALERT_TRACKING_WINDOW_MS;
  const base = { ...alert, trackingLastCheckedAt: checkedAt };

  if (!pricingResult?.ok) {
    const trackingError = pricingResult?.error ?? "Missing tracking pricing response.";

    return windowExpired
      ? {
          ...base,
          trackingStatus: "fetch-error",
          trackingResolvedAt: checkedAt,
          trackingNote: "Tracking refresh failed until the observation window expired.",
          trackingError,
        }
      : {
          ...base,
          trackingStatus: alert.trackingStatus ?? "pending",
          trackingNote: alert.trackingNote ?? "Tracking refresh failed, will retry on the next scan.",
          trackingError,
        };
  }

  const pricing = pricingResult.data;
  const priceThreshold = Number.isFinite(alert.currentPrice) ? alert.currentPrice * ALERT_SALE_MATCH_RATIO : null;
  const salesAfterAlert = (pricing.recentSales ?? [])
    .filter((sale) => {
      const soldTimestamp = saleTimestamp(sale);
      return soldTimestamp !== null && (detectedTimestamp === null || soldTimestamp > detectedTimestamp);
    })
    .sort((left, right) => saleTimestamp(left) - saleTimestamp(right));
  const matchingSales = salesAfterAlert.filter((sale) => priceThreshold === null || sale.price <= priceThreshold);
  const liveAtOrBelowAlert = (pricing.liveAuctions ?? []).filter(
    (auction) => priceThreshold !== null && Number.isFinite(auction.buyNowPrice) && auction.buyNowPrice <= priceThreshold,
  );
  const nearExpiry = liveAtOrBelowAlert.filter((auction) => {
    const endTimestamp = parseTimestamp(auction.endDate);
    return endTimestamp !== null && endTimestamp >= nowTimestamp && endTimestamp - nowTimestamp <= ALERT_NEAR_EXPIRY_MS;
  });
  const lastObservedLiveFloor = minFinite(liveAtOrBelowAlert.map((auction) => auction.buyNowPrice));
  const lastObservedNearExpiryFloor = minFinite(nearExpiry.map((auction) => auction.buyNowPrice));
  const firstMatchedSale = matchingSales[0] ?? null;
  const outcome = (trackingStatus, trackingNote, extra = {}) => ({
    ...base,
    trackingStatus,
    trackingNote,
    trackingResolvedAt: trackingStatus === "pending" ? base.trackingResolvedAt ?? null : checkedAt,
    postAlertSalesCount: salesAfterAlert.length,
    matchingSalesCount: 0,
    firstMatchedSaleAt: null,
    firstMatchedSalePrice: null,
    lastObservedLiveFloor,
    lastObservedNearExpiryFloor,
    ...extra,
  });

  if (firstMatchedSale) {
    return outcome("sold", `Completed sale seen after the alert at ${formatCoins(firstMatchedSale.price)}.`, {
      trackingResolvedAt: firstMatchedSale.soldDate ?? checkedAt,
      matchingSalesCount: matchingSales.length,
      firstMatchedSaleAt: firstMatchedSale.soldDate ?? null,
      firstMatchedSalePrice: firstMatchedSale.price,
    });
  }

  if (Number.isFinite(lastObservedNearExpiryFloor)) {
    return outcome(
      "stalled",
      `${formatCoins(lastObservedNearExpiryFloor)} was still live close to expiry, so the undercut did not clear quickly.`,
    );
  }

  if (ageMilliseconds >= ALERT_STALL_AGE_MS && Number.isFinite(lastObservedLiveFloor)) {
    return outcome(
      "stalled",
      `${formatCoins(lastObservedLiveFloor)} was still listed well after the alert, so the edge did not clear.`,
    );
  }

  if (windowExpired) {
    return salesAfterAlert.length
      ? outcome("unclear", "Later market sales appeared, but there was no direct sale signal near the alerted price.")
      : outcome("expired", "No direct sale signal was seen during the tracking window.");
  }

  return outcome("pending", "Waiting for a post-alert sale or a stale live listing signal.");
}

export function selectAlertsToTrack(alertHistory) {
  const seenTrackingKeys = new Set();

  return alertHistory
    .filter((alert) => !isResolvedAlertStatus(alert.trackingStatus ?? "pending"))
    .filter((alert) => {
      const trackingKey = identityOf(alert) || alert.alertKey;

      if (!trackingKey || seenTrackingKeys.has(trackingKey)) {
        return false;
      }

      seenTrackingKeys.add(trackingKey);
      return true;
    })
    .slice(0, ALERT_TRACKING_FETCH_LIMIT);
}

// ---------------------------------------------------------------------------
// EA search hint: the fewest in-game filters that isolate this exact card
// ---------------------------------------------------------------------------

export function buildEaSearchHint(candidate, versionCatalogResult) {
  const versions = versionCatalogResult?.ok ? versionCatalogResult.versions ?? [] : [];
  const currentVersion =
    versions.find((version) => version.itemId === candidate.itemId || version.href === candidate.href) ?? null;
  const playerName =
    currentVersion?.playerName ||
    candidate.playerName ||
    getPlayerNameFromItemHref(candidate.href) ||
    String(candidate.name ?? "").replace(/\s+\d+\s+OVR$/i, "").trim() ||
    "Player";
  const rarity = currentVersion?.rarity ?? candidate.rarity ?? "Special";
  const position = currentVersion?.primaryPosition ?? candidate.position ?? null;
  const overall = currentVersion?.overall ?? candidate.overall ?? null;
  const rarityKey = normalizeSearchKey(rarity);
  const hasSpecificRarity = Boolean(rarityKey) && rarityKey !== "special";
  const specialVersions = versions.filter((version) => !isBaseCardRarity(version.rarity));
  const sameRarity = specialVersions.filter((version) => normalizeSearchKey(version.rarity) === rarityKey);
  const sameRarityAndPosition =
    position === null
      ? []
      : sameRarity.filter((version) => normalizeSearchKey(version.primaryPosition) === normalizeSearchKey(position));
  const hint = (badge, tone, parts, detail) => ({ badge, tone, recipe: parts.filter(Boolean).join(" + "), detail });
  const verifyOverall = Number.isFinite(overall) ? `verify the ${overall} OVR card manually` : "verify the card manually";

  if (!versions.length) {
    return hasSpecificRarity
      ? hint(
          "RARITY FALLBACK",
          "cool",
          [playerName, rarity],
          `Could not load the player's version list, so use ${rarity} as the fallback filter and then ${verifyOverall}.`,
        )
      : hint(
          "MANUAL CHECK",
          "muted",
          [playerName],
          `Could not read the player's other versions. Search by name, then ${verifyOverall}.`,
        );
  }

  if (specialVersions.length === 1) {
    return hint(
      "SPECIAL ONLY",
      "positive",
      [playerName, "Special"],
      "This player only has one special version, so you can skip the rarity scroll and search by Special.",
    );
  }

  if (sameRarity.length === 1) {
    return hint(
      "RARITY ONLY",
      "cool",
      [playerName, rarity],
      `Only one ${rarity} version exists for this player, so the rarity filter is enough.`,
    );
  }

  if (position && sameRarityAndPosition.length === 1) {
    return hint(
      "RARITY + POS",
      "warning",
      [playerName, rarity, position],
      `${sameRarity.length} ${rarity} versions exist, but only one uses ${position}.`,
    );
  }

  return hint(
    "CHECK OVR",
    "caution",
    [playerName, rarity, position],
    Number.isFinite(overall)
      ? `${sameRarity.length || specialVersions.length} similar special versions exist. Filter down, then choose the ${overall} OVR card manually.`
      : "Multiple similar special versions exist, so filter down and verify the exact card manually.",
  );
}
