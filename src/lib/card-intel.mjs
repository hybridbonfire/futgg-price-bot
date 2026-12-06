const STORE_VERSION = 1;

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function roundNumber(value, digits = 1) {
  if (!Number.isFinite(value)) {
    return null;
  }

  return Number(value.toFixed(digits));
}

function incrementAverage(previousAverage, previousCount, nextValue) {
  if (!Number.isFinite(nextValue)) {
    return previousAverage ?? null;
  }

  const count = Math.max(0, Math.round(previousCount));
  if (count <= 0 || !Number.isFinite(previousAverage)) {
    return nextValue;
  }

  return previousAverage + (nextValue - previousAverage) / (count + 1);
}

function rate(numerator, denominator) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return 0;
  }

  return numerator / denominator;
}

export function createCardIntelKey(cardOrItemId, platform = "") {
  const identity =
    typeof cardOrItemId === "object" && cardOrItemId !== null
      ? cardOrItemId.itemId || cardOrItemId.href || cardOrItemId.name
      : cardOrItemId;

  if (!identity) {
    return null;
  }

  return [platform, identity].join(":");
}

export function createEmptyCardIntelStore() {
  return {
    version: STORE_VERSION,
    updatedAt: null,
    cards: {},
  };
}

export function getCardIntelEntry(store, cardOrItemId, platform = "") {
  const key = createCardIntelKey(cardOrItemId, platform);
  if (!key) {
    return null;
  }

  return store?.cards?.[key] ?? null;
}

export function summarizeCardIntelEntry(entry) {
  const seenCount = entry?.seenCount ?? 0;
  const pricedCount = entry?.pricedCount ?? 0;
  const qualifiedCount = entry?.qualifiedCount ?? 0;
  const unresolvedCount = entry?.unresolvedCount ?? 0;
  const qualifyRate = rate(qualifiedCount, pricedCount);
  const unresolvedRate = rate(unresolvedCount, seenCount);
  const liquidityScore = clamp((entry?.averageSalesLastHour ?? 0) / 6, 0, 1);
  const profitScore = clamp((entry?.averageNetProfit ?? 0) / 12_000, 0, 1);
  const recencyConfidence = seenCount >= 3 ? 1 : seenCount / 3;
  const historyConfidenceScore = Math.round(
    clamp(
      (qualifyRate * 0.42 + liquidityScore * 0.24 + profitScore * 0.18 + (1 - unresolvedRate) * 0.16) *
        100 *
        recencyConfidence,
      0,
      99,
    ),
  );

  return {
    seenCount,
    pricedCount,
    qualifyRate,
    unresolvedRate,
    liquidityScore,
    profitScore,
    historyConfidenceScore,
  };
}

export function rankCardsForPricing(cards, { platform = "", intelStore = null } = {}) {
  return cards
    .map((card, boardIndex) => {
      const intelEntry = getCardIntelEntry(intelStore, card, platform);
      const intel = summarizeCardIntelEntry(intelEntry);
      const negativeMomentum = Number.isFinite(card.momentumPercent) ? Math.max(0, -card.momentumPercent) : 0;
      // Size of the move, whichever direction: a signed value let a large drop
      // subtract without bound and push the biggest movers to the back.
      const momentumCoinsScore = Number.isFinite(card.momentumCoins)
        ? Math.min(28, Math.abs(card.momentumCoins) / 2_500)
        : 0;
      const boardScore = Math.max(0, 15 - boardIndex * 0.7);
      const priceScore = Number.isFinite(card.tilePrice)
        ? Math.min(16, Math.max(0, Math.log10(card.tilePrice + 10) * 4.3))
        : 0;
      const historyScore =
        intel.historyConfidenceScore * 0.42 +
        intel.liquidityScore * 15 +
        intel.profitScore * 11 -
        intel.unresolvedRate * 18;
      const fetchPriorityScore = roundNumber(
        negativeMomentum * 1.55 + momentumCoinsScore + boardScore + priceScore + historyScore,
        1,
      );

      return {
        ...card,
        boardIndex,
        fetchPriorityScore,
        historyConfidenceScore: intel.historyConfidenceScore,
        historicalQualifyRate: roundNumber(intel.qualifyRate * 100, 1) ?? 0,
        historicalUnresolvedRate: roundNumber(intel.unresolvedRate * 100, 1) ?? 0,
        historySeenCount: intel.seenCount,
      };
    })
    .sort((left, right) => {
      if (left.fetchPriorityScore !== right.fetchPriorityScore) {
        return (right.fetchPriorityScore ?? -Infinity) - (left.fetchPriorityScore ?? -Infinity);
      }

      if (left.boardIndex !== right.boardIndex) {
        return left.boardIndex - right.boardIndex;
      }

      return String(left.name ?? "").localeCompare(String(right.name ?? ""));
    });
}

export function computeCandidateConfidenceScore(card, intelEntry) {
  const history = summarizeCardIntelEntry(intelEntry);
  let score = 20;

  if (card.qualifies) {
    score += 14;
  }

  if (card.belowAllRecentSales) {
    score += 12;
  }

  if (card.belowRecentFloor) {
    score += 8;
  }

  if (Number.isFinite(card.edgePercent)) {
    score += Math.min(14, Math.max(0, card.edgePercent * 100 * 0.35));
  }

  if (Number.isFinite(card.conservativeNetProfit)) {
    score += Math.min(12, Math.max(0, card.conservativeNetProfit / 1_000));
  }

  if (Number.isFinite(card.salesLastHour)) {
    score += Math.min(10, card.salesLastHour * 2);
  }

  if (Number.isFinite(card.average24h) && Number.isFinite(card.currentPrice) && card.average24h > 0) {
    score += Math.min(10, Math.max(0, ((card.average24h - card.currentPrice) / card.average24h) * 100 * 0.55));
  }

  if (card.priceIsFresh) {
    score += 6;
  }

  if (Number.isFinite(card.liveAuctionCompetitiveListingCount)) {
    score += Math.max(0, 8 - Math.min(8, card.liveAuctionCompetitiveListingCount));
  }

  score += history.historyConfidenceScore * 0.14;
  score -= history.unresolvedRate * 15;

  return Math.round(clamp(score, 1, 99));
}

export function updateCardIntelStore(store, candidates, { platform = "", now = new Date().toISOString() } = {}) {
  const nextStore =
    store?.version === STORE_VERSION
      ? {
          ...store,
          cards: { ...(store.cards ?? {}) },
        }
      : createEmptyCardIntelStore();

  for (const candidate of candidates) {
    const key = createCardIntelKey(candidate, platform);
    if (!key) {
      continue;
    }

    const entry = {
      key,
      itemId: candidate.itemId ?? null,
      platform,
      name: candidate.name ?? null,
      seenCount: 0,
      pricedCount: 0,
      qualifiedCount: 0,
      rejectedCount: 0,
      unresolvedCount: 0,
      averageCurrentPrice: null,
      average24h: null,
      averageNetProfit: null,
      averageSalesLastHour: null,
      averageEdgeCoins: null,
      averageMomentumPercent: null,
      averageAuctionExitPrice: null,
      averageCompetitiveListings: null,
      averagePriceAgeSeconds: null,
      lastSeenAt: null,
      lastQualifiedAt: null,
      lastRejectedAt: null,
      lastUnresolvedAt: null,
      ...(nextStore.cards[key] ?? {}),
    };

    entry.name = candidate.name ?? entry.name;
    entry.lastSeenAt = now;
    entry.seenCount += 1;

    if (candidate.fetchError) {
      entry.unresolvedCount += 1;
      entry.lastUnresolvedAt = now;
      nextStore.cards[key] = entry;
      continue;
    }

    if (!Number.isFinite(candidate.currentPrice)) {
      nextStore.cards[key] = entry;
      continue;
    }

    const priorPricedCount = entry.pricedCount;
    entry.pricedCount += 1;

    entry.averageCurrentPrice = incrementAverage(entry.averageCurrentPrice, priorPricedCount, candidate.currentPrice);
    entry.average24h = incrementAverage(entry.average24h, priorPricedCount, candidate.average24h);
    entry.averageNetProfit = incrementAverage(entry.averageNetProfit, priorPricedCount, candidate.conservativeNetProfit);
    entry.averageSalesLastHour = incrementAverage(entry.averageSalesLastHour, priorPricedCount, candidate.salesLastHour);
    entry.averageEdgeCoins = incrementAverage(entry.averageEdgeCoins, priorPricedCount, candidate.edgeCoins);
    entry.averageMomentumPercent = incrementAverage(
      entry.averageMomentumPercent,
      priorPricedCount,
      candidate.momentumPercent,
    );
    entry.averageAuctionExitPrice = incrementAverage(
      entry.averageAuctionExitPrice,
      priorPricedCount,
      candidate.liveAuctionExitPrice,
    );
    entry.averageCompetitiveListings = incrementAverage(
      entry.averageCompetitiveListings,
      priorPricedCount,
      candidate.liveAuctionCompetitiveListingCount,
    );
    entry.averagePriceAgeSeconds = incrementAverage(
      entry.averagePriceAgeSeconds,
      priorPricedCount,
      candidate.priceAgeSeconds,
    );

    if (candidate.qualifies) {
      entry.qualifiedCount += 1;
      entry.lastQualifiedAt = now;
    } else {
      entry.rejectedCount += 1;
      entry.lastRejectedAt = now;
    }

    nextStore.cards[key] = entry;
  }

  nextStore.updatedAt = now;
  return nextStore;
}
