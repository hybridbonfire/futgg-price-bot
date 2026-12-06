import test from "node:test";
import assert from "node:assert/strict";
import {
  computeCandidateConfidenceScore,
  createEmptyCardIntelStore,
  getCardIntelEntry,
  rankCardsForPricing,
  updateCardIntelStore,
} from "../src/lib/card-intel.mjs";

test("rankCardsForPricing boosts cards with strong historical hit rate", () => {
  const intelStore = createEmptyCardIntelStore();
  intelStore.cards["ps5:history-card"] = {
    seenCount: 10,
    pricedCount: 8,
    qualifiedCount: 6,
    unresolvedCount: 0,
    averageSalesLastHour: 4,
    averageNetProfit: 9_000,
  };

  const ranked = rankCardsForPricing(
    [
      {
        itemId: "fresh-card",
        name: "Fresh Card",
        tilePrice: 42_000,
        momentumPercent: -28,
        momentumCoins: 12_000,
      },
      {
        itemId: "history-card",
        name: "History Card",
        tilePrice: 42_000,
        momentumPercent: -28,
        momentumCoins: 12_000,
      },
    ],
    {
      platform: "ps5",
      intelStore,
    },
  );

  assert.equal(ranked[0].itemId, "history-card");
  assert.ok(ranked[0].historyConfidenceScore > ranked[1].historyConfidenceScore);
  assert.ok(ranked[0].fetchPriorityScore > ranked[1].fetchPriorityScore);
});

test("updateCardIntelStore keeps rolling card performance history", () => {
  const now = "2026-06-10T10:00:00.000Z";
  const nextStore = updateCardIntelStore(
    createEmptyCardIntelStore(),
    [
      {
        itemId: "qualified-card",
        name: "Qualified Card",
        currentPrice: 30_000,
        average24h: 37_500,
        conservativeNetProfit: 5_500,
        salesLastHour: 3,
        edgeCoins: 7_500,
        momentumPercent: -26,
        liveAuctionExitPrice: 38_000,
        liveAuctionCompetitiveListingCount: 1,
        priceAgeSeconds: 18,
        qualifies: true,
      },
      {
        itemId: "unresolved-card",
        name: "Unresolved Card",
        fetchError: "pricing failed",
      },
    ],
    {
      platform: "ps5",
      now,
    },
  );

  const qualifiedEntry = getCardIntelEntry(nextStore, "qualified-card", "ps5");
  const unresolvedEntry = getCardIntelEntry(nextStore, "unresolved-card", "ps5");

  assert.equal(nextStore.updatedAt, now);
  assert.equal(qualifiedEntry.seenCount, 1);
  assert.equal(qualifiedEntry.pricedCount, 1);
  assert.equal(qualifiedEntry.qualifiedCount, 1);
  assert.equal(qualifiedEntry.averageCurrentPrice, 30_000);
  assert.equal(qualifiedEntry.average24h, 37_500);
  assert.equal(unresolvedEntry.seenCount, 1);
  assert.equal(unresolvedEntry.unresolvedCount, 1);
  assert.equal(unresolvedEntry.pricedCount, 0);
});

test("computeCandidateConfidenceScore rewards cards with proven history", () => {
  const candidate = {
    qualifies: false,
    belowAllRecentSales: false,
    belowRecentFloor: true,
    edgePercent: 0.08,
    conservativeNetProfit: 3_500,
    salesLastHour: 2,
    average24h: 56_000,
    currentPrice: 50_000,
    priceIsFresh: true,
    liveAuctionCompetitiveListingCount: 3,
  };
  const weakScore = computeCandidateConfidenceScore(candidate, null);
  const strongScore = computeCandidateConfidenceScore(candidate, {
    seenCount: 12,
    pricedCount: 10,
    qualifiedCount: 7,
    unresolvedCount: 0,
    averageSalesLastHour: 4,
    averageNetProfit: 9_500,
  });

  assert.ok(strongScore > weakScore);
  assert.ok(strongScore <= 99);
  assert.ok(weakScore >= 1);
});
