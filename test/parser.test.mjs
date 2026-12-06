import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeApiPricing,
  parseCoinValue,
  parsePricesSection,
  scoreCandidate,
  selectComparableSales,
  summarizeLiveAuctions,
} from "../src/lib/parser.mjs";

test("parseCoinValue handles FUT price formats", () => {
  assert.equal(parseCoinValue("20K"), 20_000);
  assert.equal(parseCoinValue("1.4M"), 1_400_000);
  assert.equal(parseCoinValue("390,000"), 390_000);
  assert.equal(parseCoinValue("-11,110"), -11_110);
});

test("normalizeApiPricing keeps recent sales and live auctions", () => {
  const normalized = normalizeApiPricing({
    data: {
      currentPrice: {
        price: 40_000,
        priceUpdatedAt: "2026-06-03T08:54:53.004939Z",
      },
      completedAuctions: [
        { soldDate: "2026-06-03T08:02:03.867953Z", soldPrice: 59_500 },
      ],
      liveAuctions: [
        { buyNowPrice: 50_000, endDate: "2026-06-03T09:19:47.840356Z", startingBid: 49_750 },
      ],
    },
  });

  assert.equal(normalized.currentPrice, 40_000);
  assert.equal(normalized.recentSales.length, 1);
  assert.equal(normalized.liveAuctions.length, 1);
});

test("parsePricesSection extracts current price, recent sales, and live auctions from rendered text", () => {
  const parsed = parsePricesSection(
    `Prices
83,000
June 3, 2026, 10:32 PM
Year
Month
Recent Sales
Time Sold
Price
5 minutes ago
83,000
1 hour ago
82,500
Live Auctions
Ending
Start Bid
BIN
in 39 minutes
82,500
83,000
in 5 minutes
118,000
119,000`,
    {
      nowTimestamp: Date.parse("2026-06-03T17:00:00.000Z"),
    },
  );

  assert.equal(parsed.currentPrice, 83_000);
  // The page prints this time in the viewer's own time zone, so the expected
  // instant is built the same way (the old literal only held in UTC+5:30).
  assert.equal(parsed.updatedAt, new Date(2026, 5, 3, 22, 32).toISOString());
  assert.deepEqual(
    parsed.recentSales.map((sale) => sale.price),
    [83_000, 82_500],
  );
  assert.equal(parsed.recentSales[0].soldDate, "2026-06-03T16:55:00.000Z");
  assert.deepEqual(
    parsed.liveAuctions.map((auction) => auction.buyNowPrice),
    [83_000, 119_000],
  );
});

test("parsePricesSection ignores chart labels and other non-price tokens inside the sales block", () => {
  const parsed = parsePricesSection(
    `Prices
39,500
June 11, 2026, 1:00 PM
Recent Sales
Time Sold
Price
5 minutes ago
39,500
8 minutes ago
40,000
May 27
May 29
May 31
1 hour ago
41,000
Live Auctions
Ending
Start Bid
BIN
in 7 minutes
39,250
39,750`,
    {
      nowTimestamp: Date.parse("2026-06-11T12:00:00.000Z"),
    },
  );

  assert.deepEqual(
    parsed.recentSales.map((sale) => sale.price),
    [39_500, 40_000, 41_000],
  );
  assert.deepEqual(
    parsed.recentSales.map((sale) => sale.timeSold),
    ["5 minutes ago", "8 minutes ago", "1 hour ago"],
  );
});

test("selectComparableSales filters low snipes before taking the comparable sales set", () => {
  const comparable = selectComparableSales(
    [
      { soldDate: "2026-06-03T08:44:35.907995Z", price: 47_250 },
      { soldDate: "2026-06-03T08:18:35.012133Z", price: 47_250 },
      { soldDate: "2026-06-03T08:10:35.012133Z", price: 38_750 },
      { soldDate: "2026-06-03T08:05:35.012133Z", price: 67_000 },
      { soldDate: "2026-06-03T08:00:35.012133Z", price: 67_000 },
      { soldDate: "2026-06-03T07:55:35.012133Z", price: 47_500 },
      { soldDate: "2026-06-03T07:50:35.012133Z", price: 16_000 },
    ],
    {
      lookback: 7,
      targetCount: 5,
      lowOutlierRatio: 0.75,
    },
  );

  assert.deepEqual(comparable, [47_250, 47_250, 38_750, 67_000, 67_000]);
});

test("summarizeLiveAuctions uses the lowest-bin median as the exit and tracks the floor wall", () => {
  const summary = summarizeLiveAuctions([
    { buyNowPrice: 50_000 },
    { buyNowPrice: 50_000 },
    { buyNowPrice: 50_000 },
    { buyNowPrice: 54_000 },
    { buyNowPrice: 64_500 },
  ]);

  assert.equal(summary.marketFloor, 50_000);
  assert.equal(summary.lowestFiveMedian, 50_000);
  assert.equal(summary.realisticExitPrice, 50_000);
  assert.equal(summary.floorClusterCount, 3);
  assert.equal(summary.competitiveListingCount, 3);
});

test("scoreCandidate marks strong undercuts as qualifying buys", () => {
  const scored = scoreCandidate(
    {
      href: "https://www.fut.gg/example",
      itemId: "123",
      name: "Example Card",
      tilePrice: 20_000,
    },
    {
      currentPrice: 20_000,
      updatedAt: "2026-06-03T13:16:00.000Z",
      recentSales: [
        { soldDate: "2026-06-03T13:14:00.000Z", timeSold: "2 minutes ago", price: 47_250 },
        { soldDate: "2026-06-03T13:10:00.000Z", timeSold: "6 minutes ago", price: 47_250 },
        { soldDate: "2026-06-03T13:05:00.000Z", timeSold: "11 minutes ago", price: 38_750 },
        { soldDate: "2026-06-03T13:00:00.000Z", timeSold: "16 minutes ago", price: 67_000 },
        { soldDate: "2026-06-03T12:54:00.000Z", timeSold: "22 minutes ago", price: 67_000 },
      ],
      liveAuctions: [
        { buyNowPrice: 49_000, endDate: "2026-06-03T13:30:00.000Z", startingBid: 48_500 },
        { buyNowPrice: 50_000, endDate: "2026-06-03T13:31:00.000Z", startingBid: 49_500 },
      ],
    },
    {
      comparisonSales: 5,
      lookbackSales: 5,
      minNetProfitCoins: 0,
      minSalesLastHour: 0,
      maxPriceAgeSeconds: 999_999,
      nowTimestamp: Date.parse("2026-06-03T13:16:30.000Z"),
    },
  );

  assert.ok(scored);
  assert.equal(scored.qualifies, true);
  assert.equal(scored.marketReferenceAverage, scored.averageRecent);
  assert.equal(scored.belowAllRecentSales, true);
  assert.ok(scored.edgeCoins > 25_000);
});

test("scoreCandidate rejects rebound cards when the live BIN is back above the recent-sales floor", () => {
  const scored = scoreCandidate(
    {
      href: "https://www.fut.gg/example-rebound",
      itemId: "456",
      name: "Rebound Card",
      tilePrice: 114_000,
    },
    {
      currentPrice: 390_000,
      updatedAt: "2026-06-03T14:00:00.000Z",
      recentSales: [
        { soldDate: "2026-06-03T13:39:00.000Z", timeSold: "21 minutes ago", price: 370_000 },
        { soldDate: "2026-06-03T13:37:00.000Z", timeSold: "23 minutes ago", price: 373_000 },
        { soldDate: "2026-06-03T13:35:00.000Z", timeSold: "25 minutes ago", price: 375_000 },
        { soldDate: "2026-06-03T13:32:00.000Z", timeSold: "28 minutes ago", price: 384_000 },
        { soldDate: "2026-06-03T13:31:00.000Z", timeSold: "29 minutes ago", price: 378_000 },
        { soldDate: "2026-06-03T13:27:00.000Z", timeSold: "33 minutes ago", price: 114_000 },
      ],
      liveAuctions: [],
    },
    {
      comparisonSales: 5,
      lookbackSales: 6,
      minNetProfitCoins: 0,
      minSalesLastHour: 0,
      maxPriceAgeSeconds: 999_999,
      nowTimestamp: Date.parse("2026-06-03T14:00:00.000Z"),
    },
  );

  assert.ok(scored);
  assert.equal(scored.lowestRecent, 370_000);
  assert.equal(scored.belowRecentFloor, false);
  assert.equal(scored.qualifies, false);
  assert.ok(scored.rejectionReasons.includes("edge-too-small"));
  assert.ok(scored.rejectionReasons.includes("rebounded-above-floor"));
});

test("scoreCandidate uses the 24-hour average only as context, not as the buy edge reference", () => {
  const scored = scoreCandidate(
    {
      href: "https://www.fut.gg/example-market-reference",
      itemId: "market-ref-1",
      name: "Market Reference Example",
      tilePrice: 55_000,
    },
    {
      currentPrice: 55_000,
      updatedAt: "2026-06-09T10:00:00.000Z",
      recentSales: [
        { soldDate: "2026-06-09T09:58:00.000Z", price: 68_000 },
        { soldDate: "2026-06-09T09:55:00.000Z", price: 67_000 },
        { soldDate: "2026-06-09T09:51:00.000Z", price: 66_000 },
        { soldDate: "2026-06-09T09:48:00.000Z", price: 65_000 },
        { soldDate: "2026-06-09T09:45:00.000Z", price: 64_000 },
        { soldDate: "2026-06-09T08:40:00.000Z", price: 53_000 },
        { soldDate: "2026-06-09T08:10:00.000Z", price: 52_000 },
        { soldDate: "2026-06-09T07:40:00.000Z", price: 51_000 },
        { soldDate: "2026-06-09T07:10:00.000Z", price: 50_000 },
      ],
      liveAuctions: [
        { buyNowPrice: 63_000, endDate: "2026-06-09T10:25:00.000Z" },
        { buyNowPrice: 64_000, endDate: "2026-06-09T10:24:00.000Z" },
      ],
    },
    {
      comparisonSales: 5,
      lookbackSales: 5,
      minEdgeCoins: 8_000,
      minSalesLastHour: 0,
      minAuctionWallCount: 5,
      maxPriceAgeSeconds: 999_999,
      nowTimestamp: Date.parse("2026-06-09T10:00:00.000Z"),
    },
  );

  assert.ok(scored);
  assert.equal(scored.averageRecent, 66_000);
  assert.equal(scored.average24h, 59_555.555555555555);
  assert.equal(scored.marketReferenceAverage, 66_000);
  assert.equal(scored.qualifiesOnEdge, true);
  assert.equal(scored.qualifies, true);
});

test("scoreCandidate rejects cards when the auction wall caps the realistic exit", () => {
  const scored = scoreCandidate(
    {
      href: "https://www.fut.gg/example-martinelli",
      itemId: "111",
      name: "Auction Pressure Card",
      tilePrice: 45_250,
    },
    {
      currentPrice: 45_250,
      updatedAt: "2026-06-03T08:54:53.004939Z",
      recentSales: [
        { soldDate: "2026-06-03T08:02:03.867953Z", timeSold: "2026-06-03T08:02:03.867953Z", price: 59_500 },
        { soldDate: "2026-06-03T07:46:59.289973Z", timeSold: "2026-06-03T07:46:59.289973Z", price: 54_000 },
        { soldDate: "2026-06-03T07:18:55.844087Z", timeSold: "2026-06-03T07:18:55.844087Z", price: 94_000 },
        { soldDate: "2026-06-03T07:13:37.310959Z", timeSold: "2026-06-03T07:13:37.310959Z", price: 56_000 },
        { soldDate: "2026-06-03T07:11:10.952057Z", timeSold: "2026-06-03T07:11:10.952057Z", price: 59_500 },
      ],
      liveAuctions: [
        { buyNowPrice: 50_000, endDate: "2026-06-03T09:19:47.840356Z", startingBid: 49_750 },
        { buyNowPrice: 50_000, endDate: "2026-06-03T09:15:31.097761Z", startingBid: 49_750 },
        { buyNowPrice: 50_000, endDate: "2026-06-03T09:15:19.097746Z", startingBid: 49_750 },
        { buyNowPrice: 64_500, endDate: "2026-06-03T09:15:11.210358Z", startingBid: 64_000 },
        { buyNowPrice: 64_000, endDate: "2026-06-03T09:13:14.210321Z", startingBid: 63_500 },
        { buyNowPrice: 50_000, endDate: "2026-06-03T09:11:11.817023Z", startingBid: 49_750 },
      ],
    },
    {
      comparisonSales: 5,
      lookbackSales: 5,
      minSalesLastHour: 0,
      maxPriceAgeSeconds: 999_999,
      nowTimestamp: Date.parse("2026-06-03T09:00:00.000Z"),
    },
  );

  assert.ok(scored);
  assert.equal(scored.liveAuctionExitPrice, 50_000);
  assert.equal(scored.qualifies, false);
  assert.deepEqual(scored.rejectionReasons, ["auction-wall", "profit-after-tax-too-low"]);
});

test("parseFutureTimeToIso treats recently expired auction rows as past timestamps", () => {
  assert.equal(
    parsePricesSection(
      `Prices
72,500
June 4, 2026, 7:10 AM
Recent Sales
Time Sold
Price
5 minutes ago
90,000
Live Auctions
Ending
Start Bid
BIN
21 minutes ago
80,500
81,000`,
      {
        nowTimestamp: Date.parse("2026-06-04T00:00:00.000Z"),
      },
    ).liveAuctions[0].endDate,
    "2026-06-03T23:39:00.000Z",
  );
});
