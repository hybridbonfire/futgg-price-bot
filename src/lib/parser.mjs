const EA_TAX_RATE = 0.05;
const RELATIVE_TIME_PATTERN =
  /^(?:(?<qty>\d+)\s+(?<unit>second|minute|hour|day|week|month)s?|(?<article>a|an)\s+(?<articleUnit>second|minute|hour|day|week|month))\s+ago$/i;
const FUTURE_TIME_PATTERN =
  /^in\s+(?:(?<qty>\d+)\s+(?<unit>second|minute|hour|day|week|month)s?|(?<article>a|an)\s+(?<articleUnit>second|minute|hour|day|week|month))$/i;
const STRICT_COIN_VALUE_PATTERN = /^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?[KMkm]?$/;

export function parseCoinValue(rawValue) {
  if (rawValue === null || rawValue === undefined) {
    return null;
  }

  const normalized = String(rawValue)
    .replace(/[^0-9.,\-KMkm]/g, "")
    .trim();

  if (!normalized) {
    return null;
  }

  const multiplier =
    normalized.endsWith("M") || normalized.endsWith("m")
      ? 1_000_000
      : normalized.endsWith("K") || normalized.endsWith("k")
        ? 1_000
        : 1;

  const numericPortion = multiplier === 1 ? normalized : normalized.slice(0, -1);
  const parsed = Number.parseFloat(numericPortion.replace(/,/g, ""));

  if (!Number.isFinite(parsed)) {
    return null;
  }

  return Math.round(parsed * multiplier);
}

export function formatCoins(value) {
  if (!Number.isFinite(value)) {
    return "n/a";
  }

  // 999,950 is the first value whose one-decimal K form rounds up to "1000K",
  // so it has to be shown in millions instead.
  if (Math.abs(value) >= 999_950) {
    return `${(value / 1_000_000).toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1")}M`;
  }

  if (Math.abs(value) >= 1_000) {
    return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  }

  return `${Math.round(value)}`;
}

export function average(values) {
  if (!values.length) {
    return null;
  }

  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function median(values) {
  if (!values.length) {
    return null;
  }

  const sorted = [...values].sort((left, right) => left - right);
  const middleIndex = Math.floor(sorted.length / 2);

  if (sorted.length % 2 === 1) {
    return sorted[middleIndex];
  }

  return (sorted[middleIndex - 1] + sorted[middleIndex]) / 2;
}

export function applyEaTax(price, taxRate = EA_TAX_RATE) {
  if (!Number.isFinite(price)) {
    return null;
  }

  return Math.round(price * (1 - taxRate));
}

export function normalizeLines(text) {
  return String(text ?? "")
    .replace(/\u00a0/g, " ")
    .split(/\r?\n|\t/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function getUnitDurationMilliseconds(unit) {
  switch (String(unit ?? "").toLowerCase()) {
    case "second":
      return 1_000;
    case "minute":
      return 60_000;
    case "hour":
      return 3_600_000;
    case "day":
      return 86_400_000;
    case "week":
      return 604_800_000;
    case "month":
      return 2_592_000_000;
    default:
      return null;
  }
}

function normalizeTimestampString(value) {
  const timestamp = parseTimestamp(value);
  return timestamp === null ? value ?? null : new Date(timestamp).toISOString();
}

export function parseRelativeTimeToIso(rawValue, nowTimestamp = Date.now()) {
  const normalized = String(rawValue ?? "").trim().toLowerCase();

  if (!normalized) {
    return null;
  }

  if (normalized === "just now") {
    return new Date(nowTimestamp).toISOString();
  }

  const match = normalized.match(RELATIVE_TIME_PATTERN);

  if (!match?.groups) {
    return null;
  }

  const quantity = Number.parseInt(match.groups.qty ?? "1", 10);
  const unit = match.groups.unit ?? match.groups.articleUnit;
  const duration = getUnitDurationMilliseconds(unit);

  if (!Number.isFinite(quantity) || !duration) {
    return null;
  }

  return new Date(nowTimestamp - quantity * duration).toISOString();
}

export function parseFutureTimeToIso(rawValue, nowTimestamp = Date.now()) {
  const normalized = String(rawValue ?? "").trim().toLowerCase();

  if (!normalized) {
    return null;
  }

  if (normalized === "now" || normalized === "ending now") {
    return new Date(nowTimestamp).toISOString();
  }

  if (normalized.endsWith("ago")) {
    return parseRelativeTimeToIso(normalized, nowTimestamp);
  }

  const match = normalized.match(FUTURE_TIME_PATTERN);

  if (!match?.groups) {
    return null;
  }

  const quantity = Number.parseInt(match.groups.qty ?? "1", 10);
  const unit = match.groups.unit ?? match.groups.articleUnit;
  const duration = getUnitDurationMilliseconds(unit);

  if (!Number.isFinite(quantity) || !duration) {
    return null;
  }

  return new Date(nowTimestamp + quantity * duration).toISOString();
}

function parseStandaloneCoinValue(rawValue) {
  const rawText = String(rawValue ?? "")
    .replace(/\u00a0/g, " ")
    .trim();

  if (!rawText) {
    return null;
  }

  const lettersWithoutMagnitude = rawText.replace(/[KMkm]/g, "");
  if (/[A-Za-z]/.test(lettersWithoutMagnitude)) {
    return null;
  }

  const normalized = rawText.replace(/[^0-9.,\-KMkm]/g, "");
  if (!STRICT_COIN_VALUE_PATTERN.test(normalized)) {
    return null;
  }

  return parseCoinValue(normalized);
}

export function parsePricesSection(pricesText, options = {}) {
  const { nowTimestamp = Date.now() } = options;
  const lines = normalizeLines(pricesText);
  const pricesIndex = lines.indexOf("Prices");
  const recentSalesIndex = lines.indexOf("Recent Sales");
  const liveAuctionsIndex = lines.indexOf("Live Auctions");

  if (pricesIndex === -1) {
    throw new Error("Could not find the Prices section in the player page.");
  }

  // Strict parse: the lenient parseCoinValue would read "5 minutes ago" as 5M.
  const currentPrice = parseStandaloneCoinValue(lines[pricesIndex + 1]);
  const updatedAt = normalizeTimestampString(lines[pricesIndex + 2] ?? null);
  const salesTokens =
    recentSalesIndex === -1
      ? []
      : lines
          .slice(recentSalesIndex + 1, liveAuctionsIndex === -1 ? undefined : liveAuctionsIndex)
          .filter((token) => token !== "Time Sold" && token !== "Price");
  const liveAuctionTokens =
    liveAuctionsIndex === -1
      ? []
      : lines
          .slice(liveAuctionsIndex + 1)
          .filter((token) => token !== "Ending" && token !== "Start Bid" && token !== "BIN");

  const recentSales = [];
  for (let index = 0; index < salesTokens.length; index += 1) {
    const timeSold = salesTokens[index];
    const soldDate = parseRelativeTimeToIso(timeSold, nowTimestamp);

    if (!timeSold || !soldDate) {
      continue;
    }

    let priceIndex = index + 1;
    let price = null;

    while (priceIndex < salesTokens.length && priceIndex <= index + 2) {
      const candidateToken = salesTokens[priceIndex];
      const candidatePrice = parseStandaloneCoinValue(candidateToken);

      if (Number.isFinite(candidatePrice)) {
        price = candidatePrice;
        break;
      }

      if (parseRelativeTimeToIso(candidateToken, nowTimestamp)) {
        break;
      }

      priceIndex += 1;
    }

    if (!Number.isFinite(price)) {
      continue;
    }

    recentSales.push({
      timeSold,
      soldDate,
      price,
    });
    index = priceIndex;
  }

  const liveAuctions = [];
  for (let index = 0; index < liveAuctionTokens.length; index += 1) {
    const ending = liveAuctionTokens[index];
    const endDate = parseFutureTimeToIso(ending, nowTimestamp);

    if (!ending || !endDate) {
      continue;
    }

    const startingBid = parseStandaloneCoinValue(liveAuctionTokens[index + 1]);
    const buyNowPrice = parseStandaloneCoinValue(liveAuctionTokens[index + 2]);

    if (!Number.isFinite(buyNowPrice)) {
      continue;
    }

    liveAuctions.push({
      ending,
      endDate,
      startingBid,
      buyNowPrice,
    });
    index += 2;
  }

  return {
    currentPrice,
    updatedAt,
    recentSales,
    liveAuctions,
  };
}

export function normalizeApiPricing(payload) {
  const data = payload?.data ?? payload ?? {};

  return {
    currentPrice: data.currentPrice?.price ?? null,
    updatedAt: data.currentPrice?.priceUpdatedAt ?? null,
    recentSales: Array.isArray(data.completedAuctions)
      ? data.completedAuctions
          .map((auction) => ({
            timeSold: auction?.soldDate ?? null,
            soldDate: auction?.soldDate ?? null,
            price: auction?.soldPrice ?? null,
          }))
          .filter((auction) => auction.soldDate && Number.isFinite(auction.price))
      : [],
    liveAuctions: Array.isArray(data.liveAuctions)
      ? data.liveAuctions
          .map((auction) => ({
            buyNowPrice: auction?.buyNowPrice ?? null,
            endDate: auction?.endDate ?? null,
            startingBid: auction?.startingBid ?? null,
          }))
          .filter((auction) => Number.isFinite(auction.buyNowPrice))
      : [],
  };
}

export function parseTimestamp(value) {
  if (!value) {
    return null;
  }

  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function countSalesWithinMinutes(recentSales, minutes, nowTimestamp = Date.now()) {
  const windowStart = nowTimestamp - minutes * 60_000;

  return recentSales.filter((sale) => {
    const soldTimestamp = parseTimestamp(sale.soldDate ?? sale.timeSold);
    return soldTimestamp !== null && soldTimestamp >= windowStart;
  }).length;
}

export function selectSalesWithinHours(recentSales, hours, nowTimestamp = Date.now()) {
  const windowStart = nowTimestamp - hours * 60 * 60_000;

  return recentSales.filter((sale) => {
    const soldTimestamp = parseTimestamp(sale.soldDate ?? sale.timeSold);
    return soldTimestamp !== null && soldTimestamp >= windowStart;
  });
}

export function selectComparableSales(recentSales, options = {}) {
  const {
    lookback = 12,
    targetCount = 5,
    lowOutlierRatio = 0.75,
  } = options;

  const recentPrices = recentSales
    .slice(0, lookback)
    .map((sale) => sale.price)
    .filter(Number.isFinite);

  if (!recentPrices.length) {
    return [];
  }

  const baselineMedian = median(recentPrices);
  const filteredPrices = recentPrices.filter(
    (price) => baselineMedian === null || price >= baselineMedian * lowOutlierRatio,
  );
  const comparable = (filteredPrices.length >= targetCount ? filteredPrices : recentPrices).slice(0, targetCount);

  return comparable;
}

export function summarizeLiveAuctions(liveAuctions, options = {}) {
  const {
    targetCount = 5,
    floorClusterWindowCoins = 1_000,
    floorClusterWindowPercent = 0.02,
  } = options;

  const sortedBuyNows = liveAuctions
    .map((auction) => auction.buyNowPrice)
    .filter(Number.isFinite)
    .sort((left, right) => left - right);

  if (!sortedBuyNows.length) {
    return {
      marketFloor: null,
      realisticExitPrice: null,
      lowestFiveMedian: null,
      floorClusterCount: 0,
      lowestBins: [],
      listingCount: 0,
      competitiveListingCount: 0,
      competitiveCeiling: null,
    };
  }

  const lowestBins = sortedBuyNows.slice(0, Math.min(targetCount, sortedBuyNows.length));
  const marketFloor = sortedBuyNows[0];
  const lowestFiveMedian = median(lowestBins);
  const realisticExitPrice = lowestFiveMedian;
  const clusterWindow = Math.max(floorClusterWindowCoins, marketFloor * floorClusterWindowPercent);
  const floorClusterCount = sortedBuyNows.filter((price) => price <= marketFloor + clusterWindow).length;
  const competitiveCeiling = marketFloor + clusterWindow;

  return {
    marketFloor,
    realisticExitPrice,
    lowestFiveMedian,
    floorClusterCount,
    competitiveListingCount: floorClusterCount,
    competitiveCeiling,
    lowestBins,
    listingCount: sortedBuyNows.length,
  };
}

export function scoreCandidate(card, pricing, options = {}) {
  const {
    lookbackSales = 12,
    comparisonSales = 5,
    floorClusterWindowCoins = 1_000,
    floorClusterWindowPercent = 0.02,
    lowOutlierRatio = 0.75,
    minEdgeCoins = 3_000,
    minEdgePercent = 0.05,
    minAuctionWallCount = 4,
    minNetProfitCoins = 2_500,
    minSalesLastHour = 2,
    maxPriceAgeSeconds = 900,
    nowTimestamp = Date.now(),
    requireBelowRecentFloor = true,
  } = options;

  const comparableSales = selectComparableSales(pricing.recentSales, {
    lookback: lookbackSales,
    targetCount: comparisonSales,
    lowOutlierRatio,
  });

  if (!Number.isFinite(pricing.currentPrice) || comparableSales.length < comparisonSales) {
    return null;
  }

  const averageRecent = average(comparableSales);
  const medianRecent = median(comparableSales);
  const lowestRecent = Math.min(...comparableSales);
  const sales24h = selectSalesWithinHours(pricing.recentSales, 24, nowTimestamp);
  const comparableSales24h = sales24h.length
    ? selectComparableSales(sales24h, {
        lookback: sales24h.length,
        targetCount: Math.min(12, sales24h.length),
        lowOutlierRatio,
      })
    : [];
  const average24h = comparableSales24h.length >= 4 ? average(comparableSales24h) : null;
  const lowest24h = comparableSales24h.length ? Math.min(...comparableSales24h) : null;
  const marketReferenceAverage = averageRecent;
  const liveAuctionSummary = summarizeLiveAuctions(pricing.liveAuctions ?? [], {
    targetCount: comparisonSales,
    floorClusterWindowCoins,
    floorClusterWindowPercent,
  });
  const liveAuctionMarketFloor = liveAuctionSummary.marketFloor;
  const liveAuctionExitPrice = liveAuctionSummary.realisticExitPrice;
  const realisticExitPrice = [lowestRecent, liveAuctionExitPrice].filter(Number.isFinite).reduce(
    (lowest, value) => (lowest === null ? value : Math.min(lowest, value)),
    null,
  );
  const edgeCoins = averageRecent - pricing.currentPrice;
  const edgePercent = averageRecent > 0 ? edgeCoins / averageRecent : 0;
  const floorGapCoins = lowestRecent - pricing.currentPrice;
  const floorGapPercent = lowestRecent > 0 ? floorGapCoins / lowestRecent : 0;
  const belowRecentFloor = pricing.currentPrice < lowestRecent;
  const belowAllRecentSales = comparableSales.every((price) => pricing.currentPrice < price);
  const liveAuctionGapCoins =
    Number.isFinite(liveAuctionExitPrice) && Number.isFinite(pricing.currentPrice)
      ? liveAuctionExitPrice - pricing.currentPrice
      : null;
  const liveAuctionGapPercent =
    Number.isFinite(liveAuctionGapCoins) && Number.isFinite(liveAuctionExitPrice) && liveAuctionExitPrice > 0
      ? liveAuctionGapCoins / liveAuctionExitPrice
      : null;
  const conservativeExitPrice = realisticExitPrice;
  const conservativeExitAfterTax = applyEaTax(realisticExitPrice);
  const conservativeNetProfit =
    Number.isFinite(conservativeExitAfterTax) && Number.isFinite(pricing.currentPrice)
      ? conservativeExitAfterTax - pricing.currentPrice
      : null;
  const averageExitAfterTax = applyEaTax(averageRecent);
  const averageNetProfit =
    Number.isFinite(averageExitAfterTax) && Number.isFinite(pricing.currentPrice)
      ? averageExitAfterTax - pricing.currentPrice
      : null;
  const liveAuctionExitAfterTax = applyEaTax(liveAuctionExitPrice);
  const liveAuctionNetProfit =
    Number.isFinite(liveAuctionExitAfterTax) && Number.isFinite(pricing.currentPrice)
      ? liveAuctionExitAfterTax - pricing.currentPrice
      : null;
  const salesLast15Minutes = countSalesWithinMinutes(pricing.recentSales, 15, nowTimestamp);
  const salesLast30Minutes = countSalesWithinMinutes(pricing.recentSales, 30, nowTimestamp);
  const salesLastHour = countSalesWithinMinutes(pricing.recentSales, 60, nowTimestamp);
  const priceUpdatedTimestamp = parseTimestamp(pricing.updatedAt);
  const priceAgeSeconds =
    priceUpdatedTimestamp === null ? null : Math.max(0, Math.round((nowTimestamp - priceUpdatedTimestamp) / 1_000));
  // Fail closed: a price with no readable timestamp is never treated as fresh.
  const priceIsFresh = priceAgeSeconds !== null && priceAgeSeconds <= maxPriceAgeSeconds;
  const enoughLiquidity = salesLastHour >= minSalesLastHour;
  const enoughNetProfit = Number.isFinite(conservativeNetProfit) && conservativeNetProfit >= minNetProfitCoins;
  const hasAuctionPressure =
    liveAuctionSummary.floorClusterCount >= minAuctionWallCount && Number.isFinite(liveAuctionMarketFloor);
  const auctionExitCapsRecentValue =
    Number.isFinite(liveAuctionExitPrice) && Number.isFinite(lowestRecent) && liveAuctionExitPrice < lowestRecent;
  const qualifiesOnEdge = edgeCoins >= minEdgeCoins && edgePercent >= minEdgePercent;
  const qualifies =
    qualifiesOnEdge &&
    (!requireBelowRecentFloor || belowRecentFloor) &&
    enoughNetProfit &&
    enoughLiquidity &&
    priceIsFresh;

  const rejectionReasons = [];

  if (!qualifiesOnEdge) {
    rejectionReasons.push("edge-too-small");
  }

  if (requireBelowRecentFloor && !belowRecentFloor) {
    rejectionReasons.push("rebounded-above-floor");
  }

  if (hasAuctionPressure && auctionExitCapsRecentValue) {
    rejectionReasons.push("auction-wall");
  }

  if (!enoughNetProfit) {
    rejectionReasons.push("profit-after-tax-too-low");
  }

  if (!enoughLiquidity) {
    rejectionReasons.push("low-liquidity");
  }

  if (!priceIsFresh) {
    rejectionReasons.push("stale-price");
  }

  return {
    ...card,
    currentPrice: pricing.currentPrice,
    updatedAt: pricing.updatedAt,
    recentSales: pricing.recentSales,
    liveAuctions: pricing.liveAuctions ?? [],
    comparableSales,
    comparableSales24h,
    averageRecent,
    medianRecent,
    average24h,
    marketReferenceAverage,
    lowestRecent,
    lowest24h,
    liveAuctionMarketFloor,
    liveAuctionExitPrice,
    liveAuctionExitAfterTax,
    liveAuctionNetProfit,
    liveAuctionGapCoins,
    liveAuctionGapPercent,
    liveAuctionListingCount: liveAuctionSummary.listingCount,
    liveAuctionFloorClusterCount: liveAuctionSummary.floorClusterCount,
    liveAuctionCompetitiveListingCount: liveAuctionSummary.competitiveListingCount,
    liveAuctionCompetitiveCeiling: liveAuctionSummary.competitiveCeiling,
    liveAuctionLowestBins: liveAuctionSummary.lowestBins,
    realisticExitPrice,
    edgeCoins,
    edgePercent,
    floorGapCoins,
    floorGapPercent,
    belowRecentFloor,
    belowAllRecentSales,
    conservativeExitPrice,
    conservativeExitAfterTax,
    conservativeNetProfit,
    averageExitAfterTax,
    averageNetProfit,
    salesLast15Minutes,
    salesLast30Minutes,
    salesLastHour,
    priceAgeSeconds,
    priceIsFresh,
    enoughLiquidity,
    enoughNetProfit,
    hasAuctionPressure,
    qualifiesOnEdge,
    qualifies,
    rejectionReasons,
    sales24hCount: sales24h.length,
  };
}
