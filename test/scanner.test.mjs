import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDashboardCandidates,
  buildRecentAlerts,
  createCandidatePresenceKey,
  createPricingSnapshotKey,
  shouldReuseRejectedPricing,
} from "../src/lib/scanner.mjs";

test("createCandidatePresenceKey stays stable for the same card across scans", () => {
  const key = createCandidatePresenceKey(
    {
      itemId: "50504858",
      currentPrice: 96_500,
      updatedAt: "2026-06-03T23:32:00.000Z",
    },
    "ps5",
  );

  assert.equal(key, "ps5:50504858");
});

test("createPricingSnapshotKey changes when the momentum snapshot changes", () => {
  const baseCard = {
    itemId: "50504858",
    tilePrice: 47_000,
    momentumPercent: -31,
  };

  assert.equal(
    createPricingSnapshotKey(baseCard, "ps5"),
    "ps5:50504858:47000:-31",
  );
  assert.notEqual(
    createPricingSnapshotKey({ ...baseCard, tilePrice: 48_000 }, "ps5"),
    createPricingSnapshotKey(baseCard, "ps5"),
  );
});

test("buildRecentAlerts only emits cards that newly enter the live shortlist", () => {
  const priorLiveCandidateKeys = new Set(["ps5:50504858"]);
  const detectedAt = "2026-06-04T00:10:00.000Z";
  const recentAlerts = buildRecentAlerts({
    liveCandidates: [
      { itemId: "50504858", name: "Claudio Marchisio" },
      { itemId: "50505624", name: "Enzo Fernandez" },
    ],
    priorLiveCandidateKeys,
    platform: "ps5",
    detectedAt,
  });

  assert.equal(recentAlerts.length, 1);
  assert.equal(recentAlerts[0].itemId, "50505624");
  assert.equal(recentAlerts[0].detectedAt, detectedAt);
  assert.equal(recentAlerts[0].alertKey, "ps5:50505624:2026-06-04T00:10:00.000Z");
});

test("shouldReuseRejectedPricing only reuses recent stable rejections for the same snapshot", () => {
  const card = {
    itemId: "50504858",
    tilePrice: 47_000,
    momentumPercent: -31,
  };
  const cacheEntry = {
    snapshotKey: createPricingSnapshotKey(card, "ps5"),
    cachedAt: "2026-06-09T10:00:00.000Z",
    qualifies: false,
    fetchError: null,
    rejectionReasons: ["auction-wall"],
    pricing: {
      currentPrice: 49_000,
      updatedAt: "2026-06-09T09:59:40.000Z",
      recentSales: [],
      liveAuctions: [],
    },
  };

  assert.equal(
    shouldReuseRejectedPricing(cacheEntry, card, "ps5", {
      nowTimestamp: Date.parse("2026-06-09T10:00:20.000Z"),
      reuseWindowMs: 30_000,
    }),
    true,
  );
  assert.equal(
    shouldReuseRejectedPricing(cacheEntry, { ...card, tilePrice: 48_000 }, "ps5", {
      nowTimestamp: Date.parse("2026-06-09T10:00:20.000Z"),
      reuseWindowMs: 30_000,
    }),
    false,
  );
  assert.equal(
    shouldReuseRejectedPricing(
      { ...cacheEntry, rejectionReasons: ["fetch-error"] },
      card,
      "ps5",
      {
        nowTimestamp: Date.parse("2026-06-09T10:00:20.000Z"),
        reuseWindowMs: 30_000,
      },
    ),
    false,
  );
  assert.equal(
    shouldReuseRejectedPricing(cacheEntry, card, "ps5", {
      nowTimestamp: Date.parse("2026-06-09T10:00:45.000Z"),
      reuseWindowMs: 30_000,
    }),
    false,
  );
});

test("buildDashboardCandidates keeps a prior live card when the next scan cannot re-check it", () => {
  const dashboardCandidates = buildDashboardCandidates({
    previousCandidates: [
      {
        itemId: "balde-1",
        name: "Balde Example",
        rank: 1,
        detectedAt: "2026-06-09T10:00:00.000Z",
        lastSeenLiveAt: "2026-06-09T10:00:00.000Z",
        conservativeNetProfit: 6_000,
      },
    ],
    latestLiveCandidates: [],
    rankedCandidates: [
      {
        itemId: "someone-else",
        name: "Other Card",
        qualifies: false,
        fetchError: "pricing failed",
      },
    ],
    platform: "ps5",
    now: "2026-06-09T10:00:20.000Z",
    maxCandidates: 6,
    retentionMs: 60_000,
  });

  assert.equal(dashboardCandidates.length, 1);
  assert.equal(dashboardCandidates[0].itemId, "balde-1");
  assert.equal(dashboardCandidates[0].boardStatus, "holding");
});

test("buildDashboardCandidates removes a prior live card when a later successful scan disproves it", () => {
  const dashboardCandidates = buildDashboardCandidates({
    previousCandidates: [
      {
        itemId: "balde-1",
        name: "Balde Example",
        rank: 1,
        detectedAt: "2026-06-09T10:00:00.000Z",
        lastSeenLiveAt: "2026-06-09T10:00:00.000Z",
        conservativeNetProfit: 6_000,
      },
    ],
    latestLiveCandidates: [],
    rankedCandidates: [
      {
        itemId: "balde-1",
        name: "Balde Example",
        qualifies: false,
        fetchError: null,
        rejectionReasons: ["auction-wall"],
      },
    ],
    platform: "ps5",
    now: "2026-06-09T10:00:20.000Z",
    maxCandidates: 6,
    retentionMs: 60_000,
  });

  assert.equal(dashboardCandidates.length, 0);
});

test("buildDashboardCandidates keeps existing live card slots stable when fresh ranks change", () => {
  const dashboardCandidates = buildDashboardCandidates({
    previousCandidates: [
      {
        itemId: "card-a",
        name: "Card A",
        rank: 1,
        boardSlot: 0,
        detectedAt: "2026-06-09T10:00:00.000Z",
        lastSeenLiveAt: "2026-06-09T10:00:00.000Z",
        conservativeNetProfit: 6_000,
      },
      {
        itemId: "card-b",
        name: "Card B",
        rank: 2,
        boardSlot: 1,
        detectedAt: "2026-06-09T10:00:00.000Z",
        lastSeenLiveAt: "2026-06-09T10:00:00.000Z",
        conservativeNetProfit: 5_000,
      },
    ],
    latestLiveCandidates: [
      {
        itemId: "card-b",
        name: "Card B",
        qualifies: true,
        rank: 1,
        conservativeNetProfit: 9_000,
      },
      {
        itemId: "card-a",
        name: "Card A",
        qualifies: true,
        rank: 2,
        conservativeNetProfit: 4_000,
      },
    ],
    rankedCandidates: [
      {
        itemId: "card-b",
        name: "Card B",
        qualifies: true,
        rank: 1,
        conservativeNetProfit: 9_000,
      },
      {
        itemId: "card-a",
        name: "Card A",
        qualifies: true,
        rank: 2,
        conservativeNetProfit: 4_000,
      },
    ],
    platform: "ps5",
    now: "2026-06-09T10:00:20.000Z",
    maxCandidates: 6,
  });

  assert.deepEqual(
    dashboardCandidates.map((candidate) => candidate.itemId),
    ["card-a", "card-b"],
  );
  assert.deepEqual(
    dashboardCandidates.map((candidate) => candidate.shortlistRank),
    [1, 2],
  );
});

test("buildDashboardCandidates lets new live cards replace holding slots before reusing them", () => {
  const dashboardCandidates = buildDashboardCandidates({
    previousCandidates: [
      {
        itemId: "card-a",
        name: "Card A",
        rank: 1,
        boardSlot: 0,
        detectedAt: "2026-06-09T10:00:00.000Z",
        lastSeenLiveAt: "2026-06-09T10:00:00.000Z",
        conservativeNetProfit: 6_000,
      },
      {
        itemId: "card-b",
        name: "Card B",
        rank: 2,
        boardSlot: 1,
        detectedAt: "2026-06-09T10:00:00.000Z",
        lastSeenLiveAt: "2026-06-09T10:00:00.000Z",
        conservativeNetProfit: 5_000,
      },
    ],
    latestLiveCandidates: [
      {
        itemId: "card-a",
        name: "Card A",
        qualifies: true,
        rank: 1,
        conservativeNetProfit: 6_500,
      },
      {
        itemId: "card-c",
        name: "Card C",
        qualifies: true,
        rank: 2,
        conservativeNetProfit: 4_500,
      },
    ],
    rankedCandidates: [
      {
        itemId: "card-a",
        name: "Card A",
        qualifies: true,
        rank: 1,
        conservativeNetProfit: 6_500,
      },
      {
        itemId: "card-b",
        name: "Card B",
        qualifies: false,
        fetchError: "pricing failed",
      },
      {
        itemId: "card-c",
        name: "Card C",
        qualifies: true,
        rank: 2,
        conservativeNetProfit: 4_500,
      },
    ],
    platform: "ps5",
    now: "2026-06-09T10:00:20.000Z",
    maxCandidates: 2,
    retentionMs: 60_000,
  });

  assert.deepEqual(
    dashboardCandidates.map((candidate) => candidate.itemId),
    ["card-a", "card-c"],
  );
  assert.deepEqual(
    dashboardCandidates.map((candidate) => candidate.boardStatus),
    ["live", "live"],
  );
});
