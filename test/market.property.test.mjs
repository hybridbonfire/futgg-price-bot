// Property tests for the market maths (parser.mjs) and card history (card-intel.mjs).
// Each test names the invariant it pins; docs/invariants.md has the reasoning.
import test from "node:test";
import assert from "node:assert/strict";
import { forAll, gen, shuffled } from "../test-support/prop.mjs";
import {
  applyEaTax,
  average,
  formatCoins,
  median,
  normalizeApiPricing,
  parseCoinValue,
  parseFutureTimeToIso,
  parsePricesSection,
  parseRelativeTimeToIso,
  scoreCandidate,
  selectComparableSales,
  summarizeLiveAuctions,
} from "../src/lib/parser.mjs";
import {
  computeCandidateConfidenceScore,
  createEmptyCardIntelStore,
  getCardIntelEntry,
  rankCardsForPricing,
  summarizeCardIntelEntry,
  updateCardIntelStore,
} from "../src/lib/card-intel.mjs";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const UNIT_MS = { second: 1_000, minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000 };
const price = gen.map(gen.int(2, 60_000), (steps) => steps * 250);
const isoAgo = (milliseconds) => new Date(NOW - milliseconds).toISOString();
const sale = gen.record({ minutesAgo: gen.int(0, 2_000), price });
const toSale = ({ minutesAgo, price: soldPrice }) => ({ soldDate: isoAgo(minutesAgo * 60_000), price: soldPrice });
const market = gen.record({
  currentPrice: price,
  priceAgeSeconds: gen.int(0, 3_000),
  sales: gen.array(sale, 0, 20),
  bins: gen.array(price, 0, 12),
  options: gen.record({
    comparisonSales: gen.int(3, 6),
    lookbackSales: gen.int(6, 14),
    minEdgeCoins: gen.int(0, 10_000),
    minEdgePercent: gen.float(0.01, 0.2),
    minNetProfitCoins: gen.int(-2_000, 8_000),
    minSalesLastHour: gen.int(0, 4),
    minAuctionWallCount: gen.int(1, 5),
    maxPriceAgeSeconds: gen.int(60, 2_000),
    lowOutlierRatio: gen.float(0.4, 0.99),
    requireBelowRecentFloor: gen.bool(),
  }),
});

function toPricing({ currentPrice, priceAgeSeconds, sales, bins }) {
  return {
    currentPrice,
    updatedAt: isoAgo(priceAgeSeconds * 1_000),
    recentSales: [...sales].sort((left, right) => left.minutesAgo - right.minutesAgo).map(toSale),
    liveAuctions: bins.map((buyNowPrice) => ({ buyNowPrice, endDate: isoAgo(-600_000), startingBid: buyNowPrice - 250 })),
  };
}

const score = (input, pricing = toPricing(input)) =>
  scoreCandidate({ itemId: "1", name: "Card" }, pricing, { ...input.options, nowTimestamp: NOW });

// --- coin text ---------------------------------------------------------------

test("coins: any whole amount survives being printed with thousands separators and parsed back", () => {
  forAll(gen.int(-15_000_000, 15_000_000), (coins) => {
    assert.equal(parseCoinValue(coins.toLocaleString("en-US")), coins);
    assert.equal(parseCoinValue(` ${coins.toLocaleString("en-US")} coins`), coins);
  });
});

test("coins: K and M suffixes scale by exactly 1,000 and 1,000,000", () => {
  forAll(gen.record({ tenths: gen.int(1, 9_999), suffix: gen.pick(["K", "k", "M", "m"]) }), ({ tenths, suffix }) => {
    const scale = suffix.toLowerCase() === "k" ? 1_000 : 1_000_000;
    assert.equal(parseCoinValue(`${tenths / 10}${suffix}`), Math.round((tenths / 10) * scale));
  });
});

test("coins: formatCoins is canonical, never prints 1000K, and reads back within its rounding step", () => {
  forAll(gen.oneOf(gen.int(0, 20_000_000), gen.int(999_000, 1_001_000)), (coins) => {
    const text = formatCoins(coins);
    const step = coins >= 999_950 ? 5_000 : coins >= 1_000 ? 50 : 0.5;

    assert.match(text, /^\d{1,3}(\.\d{1,2})?[KM]?$/);
    assert.ok(Math.abs(parseCoinValue(text) - coins) <= step, `${coins} -> ${text}`);
    assert.ok(parseCoinValue(formatCoins(coins + 1)) >= parseCoinValue(text), "formatting keeps order");
  });
  assert.equal(formatCoins(999_949), "999.9K");
  assert.equal(formatCoins(999_950), "1M");
});

test("coins: EA tax never raises a price, keeps order, and is 5% to the nearest coin", () => {
  forAll(gen.record({ low: gen.int(0, 15_000_000), extra: gen.int(0, 100_000) }), ({ low, extra }) => {
    assert.ok(applyEaTax(low) <= low);
    assert.ok(applyEaTax(low + extra) >= applyEaTax(low));
    assert.ok(Math.abs(applyEaTax(low) - low * 0.95) <= 0.5);
  });
});

// --- relative times ------------------------------------------------------------

test("time: 'N units ago' and 'in N units' are exact mirror images around now", () => {
  forAll(gen.record({ quantity: gen.int(1, 59), unit: gen.pick(Object.keys(UNIT_MS)) }), ({ quantity, unit }) => {
    const plural = quantity === 1 ? unit : `${unit}s`;
    const past = Date.parse(parseRelativeTimeToIso(`${quantity} ${plural} ago`, NOW));
    const future = Date.parse(parseFutureTimeToIso(`in ${quantity} ${plural}`, NOW));

    assert.equal(NOW - past, quantity * UNIT_MS[unit]);
    assert.equal(future - NOW, quantity * UNIT_MS[unit]);
    // Regression: an auction row that already ended reads "N minutes ago" and must land in the past.
    assert.equal(Date.parse(parseFutureTimeToIso(`${quantity} ${plural} ago`, NOW)), past);
  });
  assert.equal(Date.parse(parseRelativeTimeToIso("an hour ago", NOW)), NOW - UNIT_MS.hour);
  assert.equal(parseRelativeTimeToIso("May 27", NOW), null);
});

// --- rendered price table ------------------------------------------------------

const NOISE = ["May 27", "Year", "Month", "Jun 3", "Price history", "PS", "Lowest BIN", "--"];
const renderedPage = gen.record({
  current: price,
  sales: gen.array(gen.record({ minutes: gen.int(1, 59), price, noise: gen.array(gen.pick(NOISE), 0, 2) }), 0, 8),
  auctions: gen.array(gen.record({ minutes: gen.int(1, 59), bin: price, ended: gen.bool() }), 0, 6),
});

test("page text: sales and auctions are read back exactly, whatever chart labels sit between the rows", () => {
  forAll(renderedPage, ({ current, sales, auctions }) => {
    const text = [
      "Prices",
      current.toLocaleString("en-US"),
      "June 3, 2026, 10:32 PM",
      "Recent Sales",
      "Time Sold",
      "Price",
      ...sales.flatMap((row) => [`${row.minutes} minutes ago`, row.price.toLocaleString("en-US"), ...row.noise]),
      "Live Auctions",
      "Ending",
      "Start Bid",
      "BIN",
      ...auctions.flatMap((row) => [
        row.ended ? `${row.minutes} minutes ago` : `in ${row.minutes} minutes`,
        (row.bin - 250).toLocaleString("en-US"),
        row.bin.toLocaleString("en-US"),
      ]),
    ].join("\n");
    const parsed = parsePricesSection(text, { nowTimestamp: NOW });

    assert.equal(parsed.currentPrice, current);
    assert.deepEqual(parsed.recentSales.map((row) => row.price), sales.map((row) => row.price));
    assert.deepEqual(
      parsed.recentSales.map((row) => NOW - Date.parse(row.soldDate)),
      sales.map((row) => row.minutes * 60_000),
    );
    assert.deepEqual(parsed.liveAuctions.map((row) => row.buyNowPrice), auctions.map((row) => row.bin));
    assert.deepEqual(
      parsed.liveAuctions.map((row) => Date.parse(row.endDate) - NOW),
      auctions.map((row) => (row.ended ? -1 : 1) * row.minutes * 60_000),
    );
  });
});

test("page text: a time phrase where the price should be is never read as a price", () => {
  const parsed = parsePricesSection("Prices\n5 minutes ago\nRecent Sales\nLive Auctions", { nowTimestamp: NOW });
  assert.equal(parseCoinValue("5 minutes ago"), 5_000_000, "the lenient parser really does misread this");
  assert.equal(parsed.currentPrice, null);
});

test("api payload: normalizeApiPricing accepts any junk and only ever returns usable rows", () => {
  const row = gen.oneOf(
    gen.junk(),
    gen.record({ soldDate: gen.junk(), soldPrice: gen.junk(), buyNowPrice: gen.junk(), endDate: gen.junk() }),
  );
  const payload = gen.oneOf(
    gen.junk(),
    gen.record({
      data: gen.record({
        currentPrice: gen.oneOf(gen.junk(), gen.record({ price: gen.junk(), priceUpdatedAt: gen.junk() })),
        completedAuctions: gen.oneOf(gen.junk(), gen.array(row, 0, 5)),
        liveAuctions: gen.oneOf(gen.junk(), gen.array(row, 0, 5)),
      }),
    }),
  );

  forAll(payload, (input) => {
    const normalized = normalizeApiPricing(input);
    assert.ok(normalized.recentSales.every((entry) => entry.soldDate && Number.isFinite(entry.price)));
    assert.ok(normalized.liveAuctions.every((entry) => Number.isFinite(entry.buyNowPrice)));
  });
});

// --- statistics ------------------------------------------------------------------

test("stats: median and average sit between min and max and ignore input order", () => {
  forAll(gen.array(price, 1, 15), (values, random) => {
    const reordered = shuffled(values, random);

    for (const statistic of [median, average]) {
      assert.ok(statistic(values) >= Math.min(...values) && statistic(values) <= Math.max(...values));
      assert.ok(Math.abs(statistic(values) - statistic(reordered)) < 1e-6);
    }
  });
});

test("comparable sales: an in-order pick from the lookback window, low snipes dropped when enough remain", () => {
  forAll(
    gen.record({ sales: gen.array(sale, 0, 20), lookback: gen.int(1, 14), targetCount: gen.int(1, 6), ratio: gen.float(0.4, 0.99) }),
    ({ sales, lookback, targetCount, ratio }) => {
      const window = sales.slice(0, lookback).map((entry) => entry.price);
      const comparable = selectComparableSales(sales, { lookback, targetCount, lowOutlierRatio: ratio });
      const cutoff = window.length ? median(window) * ratio : 0;
      const kept = window.filter((value) => value >= cutoff);

      assert.ok(comparable.length <= targetCount);
      assert.deepEqual(comparable, (kept.length >= targetCount ? kept : window).slice(0, targetCount));
    },
  );
});

test("live auctions: floor is the cheapest BIN, exit never undercuts it, the wall is counted from the floor", () => {
  forAll(gen.array(price, 1, 15), (bins, random) => {
    const auctions = bins.map((buyNowPrice) => ({ buyNowPrice }));
    const summary = summarizeLiveAuctions(auctions, { targetCount: 5 });

    assert.equal(summary.marketFloor, Math.min(...bins));
    assert.ok(summary.realisticExitPrice >= summary.marketFloor);
    assert.ok(summary.realisticExitPrice <= Math.max(...summary.lowestBins));
    assert.ok(summary.floorClusterCount >= 1 && summary.floorClusterCount <= summary.listingCount);
    assert.equal(summary.listingCount, bins.length);
    assert.deepEqual(summarizeLiveAuctions(shuffled(auctions, random), { targetCount: 5 }), summary);
  });
});

// --- scoring -----------------------------------------------------------------------

const HARD_REASONS = ["edge-too-small", "rebounded-above-floor", "profit-after-tax-too-low", "low-liquidity", "stale-price"];

test("scoring: a card qualifies exactly when it has no hard rejection reason, and every gate really holds", () => {
  forAll(market, (input) => {
    const scored = score(input);
    const { options } = input;

    if (!scored) {
      assert.ok(selectComparableSales(toPricing(input).recentSales, {
        lookback: options.lookbackSales,
        targetCount: options.comparisonSales,
        lowOutlierRatio: options.lowOutlierRatio,
      }).length < options.comparisonSales, "unscored only when comparable sales are short");
      return;
    }

    assert.equal(scored.qualifies, !scored.rejectionReasons.some((reason) => HARD_REASONS.includes(reason)));
    assert.ok(scored.rejectionReasons.every((reason) => [...HARD_REASONS, "auction-wall"].includes(reason)));
    assert.ok(scored.salesLast15Minutes <= scored.salesLast30Minutes && scored.salesLast30Minutes <= scored.salesLastHour);

    if (scored.qualifies) {
      assert.ok(scored.edgeCoins >= options.minEdgeCoins && scored.edgePercent >= options.minEdgePercent);
      assert.ok(scored.conservativeNetProfit >= options.minNetProfitCoins);
      assert.ok(scored.salesLastHour >= options.minSalesLastHour);
      assert.ok(scored.priceAgeSeconds <= options.maxPriceAgeSeconds);
      assert.ok(!options.requireBelowRecentFloor || scored.currentPrice < scored.lowestRecent);
    }
  });
});

test("scoring: the exit used for profit is never above the recent-sales floor or the live auction exit", () => {
  forAll(market, (input) => {
    const scored = score(input);

    if (!scored) {
      return;
    }

    assert.ok(scored.conservativeExitPrice <= scored.lowestRecent);
    assert.ok(scored.liveAuctionExitPrice === null || scored.conservativeExitPrice <= scored.liveAuctionExitPrice);
    assert.equal(scored.conservativeNetProfit, applyEaTax(scored.conservativeExitPrice) - scored.currentPrice);
  });
});

test("scoring: a higher asking price can never turn a rejected card into a buy", () => {
  forAll(gen.record({ market, raise: gen.int(1, 200) }), ({ market: input, raise }) => {
    const cheaper = score(input);
    const dearer = score({ ...input, currentPrice: input.currentPrice + raise * 250 });

    assert.ok(!(dearer?.qualifies && cheaper && !cheaper.qualifies));
  });
});

test("scoring: a price at or above the recent floor is rejected as a rebound when the floor rule is on", () => {
  forAll(market, (input) => {
    const scored = score({ ...input, options: { ...input.options, requireBelowRecentFloor: true } });

    if (scored && scored.currentPrice >= scored.lowestRecent) {
      assert.equal(scored.qualifies, false);
      assert.ok(scored.rejectionReasons.includes("rebounded-above-floor"));
    }
  });
});

test("scoring: the buy edge comes from the comparable sales only; older sales are context", () => {
  forAll(gen.record({ market, older: gen.array(price, 1, 6) }), ({ market: input, older }) => {
    const pricing = toPricing(input);
    const padded = pricing.recentSales.slice(0, input.options.lookbackSales);

    if (padded.length < input.options.lookbackSales) {
      return;
    }

    const withOlder = { ...pricing, recentSales: [...padded, ...older.map((value, index) => ({ soldDate: isoAgo((2_100 + index) * 60_000), price: value }))] };
    const base = score(input, { ...pricing, recentSales: padded });
    const extended = score(input, withOlder);

    assert.equal(extended?.edgeCoins, base?.edgeCoins);
    assert.equal(extended?.qualifiesOnEdge, base?.qualifiesOnEdge);
    assert.equal(extended?.marketReferenceAverage, base?.averageRecent);
  });
});

test("scoring: a price with no readable timestamp is never treated as fresh", () => {
  forAll(gen.record({ market, updatedAt: gen.pick([null, undefined, "", "soon", "32/13/2026"]) }), ({ market: input, updatedAt }) => {
    const scored = score(input, { ...toPricing(input), updatedAt });

    if (scored) {
      assert.equal(scored.priceIsFresh, false);
      assert.equal(scored.qualifies, false);
      assert.ok(scored.rejectionReasons.includes("stale-price"));
    }
  });
});

// --- card history ------------------------------------------------------------------

const observation = gen.record({
  itemId: gen.pick(["a", "b", "c"]),
  kind: gen.pick(["qualified", "rejected", "unresolved", "unpriced"]),
  currentPrice: price,
  conservativeNetProfit: gen.int(-5_000, 20_000),
  salesLastHour: gen.int(0, 9),
});
const toCandidate = (entry) => ({
  itemId: entry.itemId,
  name: entry.itemId,
  ...(entry.kind === "unresolved" ? { fetchError: "x" } : {}),
  ...(entry.kind === "qualified" || entry.kind === "rejected"
    ? { currentPrice: entry.currentPrice, conservativeNetProfit: entry.conservativeNetProfit, salesLastHour: entry.salesLastHour }
    : {}),
  qualifies: entry.kind === "qualified",
});

test("history: counters always add up, averages are true means, and the old store is left untouched", () => {
  forAll(gen.array(gen.array(observation, 0, 4), 0, 8), (scans) => {
    let store = createEmptyCardIntelStore();

    for (const scan of scans) {
      const frozen = JSON.stringify(store);
      const next = updateCardIntelStore(store, scan.map(toCandidate), { platform: "ps5", now: "2026-12-06T12:00:00.000Z" });
      assert.equal(JSON.stringify(store), frozen, "input store must not be mutated");
      store = next;
    }

    for (const itemId of ["a", "b", "c"]) {
      const seen = scans.flat().filter((entry) => entry.itemId === itemId);
      const priced = seen.filter((entry) => entry.kind === "qualified" || entry.kind === "rejected");
      const entry = getCardIntelEntry(store, itemId, "ps5");

      if (!seen.length) {
        assert.equal(entry, null);
        continue;
      }

      assert.equal(entry.seenCount, seen.length);
      assert.equal(entry.pricedCount, priced.length);
      assert.equal(entry.qualifiedCount + entry.rejectedCount, entry.pricedCount);
      assert.equal(entry.unresolvedCount, seen.filter((item) => item.kind === "unresolved").length);

      if (priced.length) {
        assert.ok(Math.abs(entry.averageCurrentPrice - average(priced.map((item) => item.currentPrice))) < 1e-6);
      }

      const summary = summarizeCardIntelEntry(entry);
      assert.ok(Number.isInteger(summary.historyConfidenceScore));
      assert.ok(summary.historyConfidenceScore >= 0 && summary.historyConfidenceScore <= 99);
      assert.ok(summary.qualifyRate >= 0 && summary.qualifyRate <= 1);
    }
  });
});

test("history: fetch order is a reordering of the board, best score first, and a bigger move never ranks lower", () => {
  const card = gen.record({
    tilePrice: gen.oneOf(price, gen.constant(null)),
    momentumPercent: gen.oneOf(gen.float(-60, 60), gen.constant(null)),
    momentumCoins: gen.oneOf(gen.int(-200_000, 200_000), gen.constant(null)),
  });

  forAll(gen.array(card, 0, 12), (cards) => {
    const board = cards.map((entry, index) => ({ ...entry, itemId: `card-${index}`, name: `Card ${index}` }));
    const ranked = rankCardsForPricing(board, { platform: "ps5", intelStore: createEmptyCardIntelStore() });

    assert.deepEqual(ranked.map((entry) => entry.itemId).sort(), board.map((entry) => entry.itemId).sort());
    assert.ok(ranked.every((entry) => Number.isFinite(entry.fetchPriorityScore)));
    assert.ok(ranked.every((entry, index) => index === 0 || ranked[index - 1].fetchPriorityScore >= entry.fetchPriorityScore));
  });

  forAll(gen.record({ coins: gen.int(-200_000, 200_000), extra: gen.int(0, 100_000) }), ({ coins, extra }) => {
    const priorityOf = (momentumCoins) =>
      rankCardsForPricing([{ itemId: "x", tilePrice: 50_000, momentumPercent: -10, momentumCoins }])[0].fetchPriorityScore;

    assert.ok(priorityOf(coins + Math.sign(coins || 1) * extra) >= priorityOf(coins));
  });
});

test("history: the confidence score is always a whole number from 1 to 99", () => {
  forAll(
    gen.record({
      card: gen.record({
        qualifies: gen.junk(), belowAllRecentSales: gen.bool(), belowRecentFloor: gen.bool(), edgePercent: gen.junk(),
        conservativeNetProfit: gen.junk(), salesLastHour: gen.junk(), average24h: gen.junk(), currentPrice: gen.junk(),
        priceIsFresh: gen.bool(), liveAuctionCompetitiveListingCount: gen.junk(),
      }),
      entry: gen.oneOf(gen.constant(null), gen.record({
        seenCount: gen.int(0, 50), pricedCount: gen.int(0, 50), qualifiedCount: gen.int(0, 50),
        unresolvedCount: gen.int(0, 50), averageSalesLastHour: gen.float(0, 20), averageNetProfit: gen.float(-9_000, 90_000),
      })),
    }),
    ({ card, entry }) => {
      const confidence = computeCandidateConfidenceScore(card, entry);
      assert.ok(Number.isInteger(confidence) && confidence >= 1 && confidence <= 99, String(confidence));
    },
  );
});
