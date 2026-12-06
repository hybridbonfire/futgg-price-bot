// Property tests for config, the live board, alerts, the FUT.GG client (including the
// yearly game rollover), the scan loop and the local web guard. See docs/invariants.md.
import test from "node:test";
import assert from "node:assert/strict";
import { forAll, gen } from "../test-support/prop.mjs";
import { getDefaultConfig, loadConfigFromEnvAndCli, normalizeConfig, publicConfig } from "../src/lib/config.mjs";
import {
  buildDashboardCandidates,
  buildRecentAlerts,
  createCandidatePresenceKey,
  createPricingSnapshotKey,
  evaluateAlertHistoryEntry,
  rankCandidates,
  selectAlertsToTrack,
  shouldReuseRejectedPricing,
  summarize,
} from "../src/lib/board.mjs";
import {
  createFutggClient,
  getPlayerRootUrlFromItemHref,
  inferGameYear,
  mapMomentumCard,
  matchesMomentumCard,
  buildMomentumFilters,
  parseItemHref,
} from "../src/lib/futgg-client.mjs";
import { createInitialAppState, createScanner } from "../src/lib/scanner.mjs";
import { createStateStore } from "../src/lib/state-store.mjs";
import { buildClientState, isTrustedRequest } from "../src/lib/web.mjs";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const iso = (timestamp) => new Date(timestamp).toISOString();

// --- config ----------------------------------------------------------------------

const CONFIG_KEYS = Object.keys(getDefaultConfig());
const junkConfig = (random, size) =>
  Object.fromEntries(CONFIG_KEYS.filter(() => random() < 0.5).map((key) => [key, gen.junk()(random, size)]));

test("config: any input normalizes to a config inside its documented ranges", () => {
  forAll(junkConfig, (input) => {
    const config = normalizeConfig(input);

    for (const key of ["port", "pollSeconds", "listSize", "topResults", "comparisonSales", "concurrency",
      "fallbackPricingLimit", "lookbackSales", "minOverall", "maxOverall", "minPrice", "maxPrice"]) {
      assert.ok(Number.isInteger(config[key]), `${key} must be a whole number, got ${config[key]}`);
    }

    assert.ok(config.concurrency >= 1 && config.concurrency <= 12);
    assert.ok(config.fallbackPricingLimit >= 0 && config.fallbackPricingLimit <= config.listSize);
    assert.ok(config.minOverall >= 0 && config.minOverall <= config.maxOverall && config.maxOverall <= 99);
    assert.ok(config.minPrice >= 0 && config.minPrice <= config.maxPrice);
    assert.ok(config.comparisonSales >= 3 && config.lookbackSales >= config.comparisonSales);
    assert.ok(config.pollSeconds >= 5 && config.listSize >= 3 && config.topResults >= 1);
    assert.ok(config.lowOutlierRatio >= 0.4 && config.lowOutlierRatio <= 0.99);
    assert.equal(config.platform, config.platform.toLowerCase());

    for (const list of [config.filterPositions, config.filterRarities]) {
      assert.deepEqual(list, [...new Set(list.map((entry) => entry.trim()).filter(Boolean))]);
    }
  });
});

test("config: normalizing twice changes nothing (saving settings repeatedly cannot drift)", () => {
  forAll(junkConfig, (input) => {
    const once = normalizeConfig(input);
    assert.deepEqual(normalizeConfig(once), once);
    assert.deepEqual(normalizeConfig({ ...once, ...publicConfig(once) }), once);
  });
});

test("config: every option round-trips through its CLI flag and its environment variable", () => {
  const kebab = (key) => key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  const envName = (key) =>
    ({ host: "FUTGG_HOST", port: "FUTGG_PORT" })[key] ?? key.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase();

  forAll(junkConfig, (input) => {
    const config = normalizeConfig(input);
    const text = (value) => (Array.isArray(value) ? value.join(",") : String(value));
    const settable = CONFIG_KEYS.filter((key) => text(config[key]) !== "" && !text(config[key]).startsWith("--"));
    const argv = settable.flatMap((key) => [`--${kebab(key)}`, text(config[key])]);
    const env = Object.fromEntries(settable.map((key) => [envName(key), text(config[key])]));
    const expected = normalizeConfig(Object.fromEntries(settable.map((key) => [key, config[key]])));

    assert.deepEqual(loadConfigFromEnvAndCli(argv, {}), expected);
    assert.deepEqual(loadConfigFromEnvAndCli([], env), expected);
  });
});

test("config: the dashboard never receives host, port or the one-shot flag", () => {
  const shown = publicConfig(normalizeConfig({}));
  assert.deepEqual(Object.keys(shown).sort(), CONFIG_KEYS.filter((key) => !["host", "port", "once", "demo"].includes(key)).sort());
});

// --- live board ---------------------------------------------------------------------

const POOL = ["a", "b", "c", "d", "e", "f"];
const CARD_STATES = ["live", "qualifies-outside-top", "disproved", "fetch-error", "not-rechecked"];
const boardCase = gen.record({
  maxCandidates: gen.int(1, 4),
  previousIds: gen.map(gen.array(gen.pick(POOL), 0, 6), (ids) => [...new Set(ids)]),
  ages: gen.array(gen.int(0, 300), 6, 6),
  states: gen.array(gen.pick(CARD_STATES), 6, 6),
});

function runBoardCase({ maxCandidates, previousIds, ages, states }) {
  const retentionMs = 180_000;
  const stateOf = Object.fromEntries(POOL.map((id, index) => [id, states[index]]));
  const previousCandidates = previousIds.slice(0, maxCandidates).map((itemId, index) => ({
    itemId,
    boardSlot: index,
    detectedAt: iso(NOW - 600_000),
    lastSeenLiveAt: iso(NOW - ages[POOL.indexOf(itemId)] * 1_000),
  }));
  const rankedCandidates = POOL.filter((id) => stateOf[id] !== "not-rechecked").map((itemId, index) => ({
    itemId,
    rank: index + 1,
    qualifies: stateOf[itemId] === "live" || stateOf[itemId] === "qualifies-outside-top",
    fetchError: stateOf[itemId] === "fetch-error" ? "failed" : null,
  }));
  const latestLiveCandidates = rankedCandidates.filter((candidate) => stateOf[candidate.itemId] === "live").slice(0, maxCandidates);
  const board = buildDashboardCandidates({
    previousCandidates, latestLiveCandidates, rankedCandidates, platform: "ps5", now: iso(NOW), maxCandidates, retentionMs,
  });

  return { board, previousCandidates, latestLiveCandidates, stateOf, retentionMs, ages, maxCandidates };
}

function assertBoardInvariants({ board, previousCandidates, latestLiveCandidates, stateOf, retentionMs, ages, maxCandidates }) {
  const previousIds = previousCandidates.map((candidate) => candidate.itemId);
  const ids = board.map((candidate) => candidate.itemId);
  const latestIds = latestLiveCandidates.map((candidate) => candidate.itemId);
  const stillQualifying = previousIds.filter((id) => ["live", "qualifies-outside-top"].includes(stateOf[id]));
  const mustBeLive = new Set([...latestIds, ...stillQualifying]);

  assert.ok(board.length <= maxCandidates, "never more cards than slots");
  assert.equal(new Set(ids).size, ids.length, "a card holds at most one slot");
  board.forEach((candidate, index) => {
    assert.equal(candidate.boardSlot, index);
    assert.equal(candidate.shortlistRank, index + 1);
    assert.notEqual(stateOf[candidate.itemId], "disproved", "a disproved card leaves immediately");

    if (candidate.boardStatus === "live") {
      assert.ok(mustBeLive.has(candidate.itemId));
    } else {
      assert.equal(candidate.boardStatus, "holding");
      assert.ok(previousIds.includes(candidate.itemId), "only a card that was on the board can be held");
      assert.ok(["fetch-error", "not-rechecked"].includes(stateOf[candidate.itemId]));
      assert.ok(ages[POOL.indexOf(candidate.itemId)] * 1_000 <= retentionMs, "held cards expire");
    }
  });

  assert.ok(latestIds.every((id) => ids.includes(id)), "every card in the latest top list is on the board");

  if (mustBeLive.size <= maxCandidates || board.some((candidate) => candidate.boardStatus === "holding")) {
    assert.ok([...mustBeLive].every((id) => ids.includes(id)), "a held card never takes a slot from a live one");
  }

  const survivors = previousIds.filter((id) => mustBeLive.has(id));
  assert.deepEqual(
    ids.filter((id) => survivors.includes(id)),
    survivors.filter((id) => ids.includes(id)),
    "cards that stay live keep their order",
  );
}

test("board: slot, expiry and priority rules hold for random boards", () => {
  forAll(boardCase, (input) => assertBoardInvariants(runBoardCase(input)), { runs: 2_000 });
});

test("board: the same rules hold for EVERY combination of three cards, states and board sizes", () => {
  const ages = [10, 170, 400, 0, 0, 0];
  let cases = 0;

  for (const maxCandidates of [1, 2, 3]) {
    for (const previousIds of [[], ["a"], ["a", "b"], ["b", "a"], ["a", "b", "c"], ["c", "a", "b"]]) {
      for (const first of CARD_STATES) {
        for (const second of CARD_STATES) {
          for (const third of CARD_STATES) {
            for (const fourth of ["live", "not-rechecked"]) {
              const states = [first, second, third, fourth, "not-rechecked", "not-rechecked"];
              assertBoardInvariants(runBoardCase({ maxCandidates, previousIds, ages, states }));
              cases += 1;
            }
          }
        }
      }
    }
  }

  assert.equal(cases, 3 * 6 * 125 * 2);
});

test("alerts: a card alerts when it enters the board and never again while it stays", () => {
  forAll(gen.array(gen.map(gen.array(gen.pick(POOL), 0, 4), (ids) => [...new Set(ids)]), 1, 8), (scans) => {
    let priorKeys = new Set();
    const seenAlertKeys = new Set();

    scans.forEach((liveIds, scanIndex) => {
      const liveCandidates = liveIds.map((itemId) => ({ itemId }));
      const alerts = buildRecentAlerts({
        liveCandidates, priorLiveCandidateKeys: priorKeys, platform: "ps5", detectedAt: iso(NOW + scanIndex * 20_000),
      });

      assert.deepEqual(alerts.map((alert) => alert.itemId), liveIds.filter((id) => !priorKeys.has(`ps5:${id}`)));
      alerts.forEach((alert) => {
        assert.ok(!seenAlertKeys.has(alert.alertKey), "alert keys are unique");
        seenAlertKeys.add(alert.alertKey);
        assert.equal(alert.trackingStatus, "pending");
      });
      priorKeys = new Set(liveCandidates.map((candidate) => createCandidatePresenceKey(candidate, "ps5")));
    });
  });
});

test("keys: presence ignores price changes; the reuse snapshot follows price and momentum", () => {
  forAll(
    gen.record({ itemId: gen.pick(POOL), tilePrice: gen.int(200, 900_000), momentum: gen.float(-60, 60), delta: gen.int(1, 5_000) }),
    ({ itemId, tilePrice, momentum, delta }) => {
      const card = { itemId, tilePrice, momentumPercent: momentum };
      const key = createPricingSnapshotKey(card, "ps5");

      assert.equal(createCandidatePresenceKey({ ...card, currentPrice: delta, updatedAt: "x" }, "ps5"), `ps5:${itemId}`);
      assert.equal(createPricingSnapshotKey({ ...card, name: "renamed", currentPrice: delta }, "ps5"), key);
      assert.notEqual(createPricingSnapshotKey({ ...card, tilePrice: tilePrice + delta }, "ps5"), key);
      assert.notEqual(createPricingSnapshotKey({ ...card, momentumPercent: momentum + 0.2 }, "ps5"), key);
      assert.notEqual(createPricingSnapshotKey(card, "pc"), key);
    },
  );
});

test("reuse: a rejection is only reused for the same snapshot, inside the window, for a stable reason", () => {
  const reason = gen.pick(["auction-wall", "edge-too-small", "low-liquidity", "fetch-error", "stale-price"]);

  forAll(
    gen.record({
      ageMs: gen.int(-1_000, 90_000), windowMs: gen.int(1_000, 60_000), reasons: gen.array(reason, 0, 3),
      qualifies: gen.bool(), fetchError: gen.bool(), priceMoved: gen.bool(), laterMs: gen.int(0, 90_000),
    }),
    ({ ageMs, windowMs, reasons, qualifies, fetchError, priceMoved, laterMs }) => {
      const card = { itemId: "a", tilePrice: 47_000, momentumPercent: -31 };
      const entry = {
        snapshotKey: createPricingSnapshotKey(card, "ps5"), cachedAt: iso(NOW), qualifies,
        fetchError: fetchError ? "x" : null, rejectionReasons: reasons, pricing: { currentPrice: 49_000 },
      };
      const seen = priceMoved ? { ...card, tilePrice: 48_000 } : card;
      const reuse = (at) => shouldReuseRejectedPricing(entry, seen, "ps5", { nowTimestamp: at, reuseWindowMs: windowMs });
      const stable = reasons.some((value) => !["fetch-error", "stale-price"].includes(value));

      assert.equal(reuse(NOW + ageMs), !qualifies && !fetchError && !priceMoved && stable && ageMs <= windowMs);
      assert.ok(!(reuse(NOW + Math.max(0, ageMs) + laterMs) && !reuse(NOW + Math.max(0, ageMs))), "never becomes reusable again later");
    },
  );
});

test("alert tracking: outcomes are final, 'sold' needs a real later sale, the window always closes", () => {
  const TERMINAL = ["sold", "stalled", "expired", "unclear", "fetch-error"];
  const check = gen.record({
    ageMinutes: gen.int(0, 200),
    ok: gen.bool(),
    sales: gen.array(gen.record({ minutesAfterAlert: gen.int(-30, 200), price: gen.int(10_000, 80_000) }), 0, 5),
    bins: gen.array(gen.record({ price: gen.int(10_000, 80_000), endsInMinutes: gen.int(-5, 60) }), 0, 4),
  });

  forAll(gen.record({ alertPrice: gen.int(20_000, 60_000), checks: gen.array(check, 1, 5) }), ({ alertPrice, checks }) => {
    let alert = { itemId: "a", alertKey: "ps5:a:t", detectedAt: iso(NOW), currentPrice: alertPrice, trackingStatus: "pending" };

    for (const step of checks) {
      const at = NOW + step.ageMinutes * 60_000;
      const pricing = step.ok
        ? {
            ok: true,
            data: {
              recentSales: step.sales.map((sale) => ({ soldDate: iso(NOW + sale.minutesAfterAlert * 60_000), price: sale.price })),
              liveAuctions: step.bins.map((bin) => ({ buyNowPrice: bin.price, endDate: iso(at + bin.endsInMinutes * 60_000) })),
            },
          }
        : { ok: false, error: "blocked" };

      if (!selectAlertsToTrack([alert]).length) {
        assert.ok(TERMINAL.includes(alert.trackingStatus), "only finished alerts stop being tracked");
        break;
      }

      alert = evaluateAlertHistoryEntry(alert, pricing, at);
      assert.ok([...TERMINAL, "pending"].includes(alert.trackingStatus));
      assert.equal(alert.trackingLastCheckedAt, iso(at));

      if (alert.trackingStatus === "sold") {
        assert.ok(step.sales.some((sale) => sale.minutesAfterAlert > 0 && sale.price <= alertPrice * 1.02));
      }

      if (step.ageMinutes >= 120) {
        assert.notEqual(alert.trackingStatus, "pending", "the two hour window always closes");
      } else if (!step.ok) {
        assert.equal(alert.trackingStatus, "pending", "a failed refresh inside the window decides nothing");
      }
    }
  });
});

test("ranking: a reordering with ranks 1..n, buys first, even when fields are missing", () => {
  const candidate = gen.record({
    qualifies: gen.pick([true, false, undefined]), belowRecentFloor: gen.pick([true, false, undefined]),
    belowAllRecentSales: gen.pick([true, false, undefined]),
    conservativeNetProfit: gen.pick([null, undefined, -500, 0, 4_000, 9_000]), edgeCoins: gen.pick([null, 1_000, 7_000]),
    rejectionReasons: gen.array(gen.pick(["auction-wall", "low-liquidity", "stale-price"]), 0, 2),
    fetchError: gen.pick([null, "x"]), priceIsFresh: gen.bool(),
  });

  forAll(gen.array(candidate, 0, 12), (candidates) => {
    const input = candidates.map((entry, index) => ({ ...entry, itemId: String(index) }));
    const ranked = rankCandidates(input);
    const summary = summarize(ranked);

    assert.deepEqual(ranked.map((entry) => entry.rank), input.map((entry, index) => index + 1));
    assert.deepEqual(ranked.map((entry) => entry.itemId).sort(), input.map((entry) => entry.itemId).sort());
    assert.ok(ranked.every((entry, index) => index === 0 || Boolean(ranked[index - 1].qualifies) >= Boolean(entry.qualifies)));
    assert.equal(summary.scanned, input.length);
    assert.ok(summary.freshPriceShare >= 0 && summary.freshPriceShare <= 100);
    assert.ok(Object.values(summary).every((value) => Number.isInteger(value) && value >= 0));
  });
});

// --- FUT.GG client and the yearly rollover ---------------------------------------------

test("game year: follows the late-September release for any year, never jumps back", () => {
  forAll(gen.record({ year: gen.int(2024, 2090), dayOfYear: gen.int(0, 364) }), ({ year, dayOfYear }) => {
    const timestamp = Date.UTC(year, 0, 1) + dayOfYear * 86_400_000;
    const gameYear = Number(inferGameYear(timestamp));

    assert.ok([year % 100, (year + 1) % 100].includes(gameYear));
    assert.ok(Number(inferGameYear(timestamp + 86_400_000)) % 100 === gameYear || Number(inferGameYear(timestamp + 86_400_000)) === (gameYear + 1) % 100);
  });
  assert.equal(inferGameYear(Date.UTC(2026, 8, 30)), "26");
  assert.equal(inferGameYear(Date.UTC(2026, 9, 1)), "27");
  assert.equal(inferGameYear(Date.UTC(2099, 11, 1)), "00");
});

const rawRow = gen.record({
  year: gen.int(20, 40), eaId: gen.int(1, 99_999_999), base: gen.int(1, 999_999),
  slug: gen.pick(["sidiki-cherif", "rafael-leao", "o-neil", "kim-min-jae", "x"]),
  price: gen.int(200, 5_000_000), momentum: gen.float(-90, 300), overall: gen.int(45, 99),
  rarityName: gen.pick(["Team of the week", "Rare", "Common", "FUT Champions", "Icon"]),
  position: gen.pick(["ST", "CM", "GK", "LW", "CB"]),
});
const toRaw = (row) => ({
  eaId: row.eaId, url: `/players/${row.base}-${row.slug}/${row.year}-${row.eaId}/`, game: String(row.year),
  commonName: "Some Player", overall: row.overall, rarityName: row.rarityName, position: row.position,
  isSpecial: !["Rare", "Common"].includes(row.rarityName), currentDbPrice: row.price, momentumPercentage: row.momentum,
  cardImageUrl: "https://game-assets.fut.gg/card.webp", alternativePositions: [],
});

test("card urls: every game year parses, and nothing depends on a particular year", () => {
  forAll(rawRow, (row) => {
    const card = mapMomentumCard(toRaw(row));
    const parsed = parseItemHref(card.href);

    assert.deepEqual(parsed, { basePlayerEaId: String(row.base), slug: row.slug, gameYear: String(row.year), itemId: String(row.eaId) });
    assert.equal(card.itemId, String(row.eaId));
    assert.equal(card.gameYear, String(row.year));
    assert.ok(card.href.startsWith(getPlayerRootUrlFromItemHref(card.href)));
    assert.equal(Math.sign(card.momentumCoins), card.momentumCoins === 0 ? 0 : Math.sign(row.momentum));
    assert.ok(Math.abs((card.tilePrice - card.momentumCoins) * (1 + row.momentum / 100) - card.tilePrice) <= 1 + Math.abs(row.momentum) / 100);
  });
});

test("card rows: unusable rows become null instead of throwing", () => {
  forAll(gen.oneOf(gen.junk(), gen.record({ eaId: gen.junk(), url: gen.junk(), currentDbPrice: gen.junk(), momentumPercentage: gen.junk() })), (raw) => {
    const card = mapMomentumCard(raw);
    assert.ok(card === null || (typeof card.itemId === "string" && /^\d{2}$/.test(card.gameYear)));
  });
});

function fakeFutgg({ rowsByYear = {}, priceStatus = 200, pageSize = 30 }) {
  const requests = [];
  const respond = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

  return {
    requests,
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      requests.push(parsed.pathname + parsed.search);

      if (parsed.pathname.includes("/momentum/")) {
        const rows = rowsByYear[parsed.searchParams.get("game")];

        if (rows === "error") {
          return respond(500, {});
        }

        const page = Number(parsed.searchParams.get("page"));
        const all = rows ?? [];
        const data = all.slice((page - 1) * pageSize, page * pageSize);
        return respond(200, { data, next: page * pageSize < all.length ? page + 1 : null, total: all.length });
      }

      return priceStatus === 200
        ? respond(200, { data: { currentPrice: { price: 1_000, priceUpdatedAt: iso(NOW) }, completedAuctions: [], liveAuctions: [] } })
        : respond(priceStatus, {});
    },
  };
}

test("board fetch: returns the first matching cards in board order, capped, from one game year", async () => {
  const cases = [];
  forAll(
    gen.record({ rows: gen.array(rawRow, 0, 80), listSize: gen.int(3, 40), minOverall: gen.int(0, 90), onlySpecialCards: gen.bool(), positions: gen.pick([[], ["ST"], ["GK", "CM"]]) }),
    (input) => cases.push(input),
    { runs: 60 },
  );

  for (const { rows, listSize, minOverall, onlySpecialCards, positions } of cases) {
    const raws = rows.map((row) => toRaw({ ...row, year: 27 }));
    const site = fakeFutgg({ rowsByYear: { 27: raws } });
    const client = createFutggClient({ fetchImpl: site.fetchImpl, now: () => NOW });
    const config = normalizeConfig({ listSize, minOverall, onlySpecialCards, filterPositions: positions });
    const result = await client.listMomentumCards(config);
    const filters = buildMomentumFilters(config);
    const expected = raws.slice(0, 120).map(mapMomentumCard).filter((card) => matchesMomentumCard(card, filters));

    // With no rows at all for FC 27 the client also asks for FC 26, hence up to 5 requests.
    assert.ok(site.requests.length <= 5, "at most four pages of the board are read per game year");
    assert.ok(result.cards.length <= listSize);
    assert.deepEqual(result.cards.map((card) => card.itemId), expected.slice(0, result.cards.length).map((card) => card.itemId));
    assert.ok(result.cards.every((card) => card.gameYear === result.gameYear));

    if (expected.length >= listSize) {
      assert.equal(result.cards.length, listSize);
    }
  }
});

test("yearly rollover: uses the new game when it has cards, the previous one until then, and says so when the site changed", async () => {
  const row = (year, eaId) => toRaw({ year, eaId, base: 1, slug: "x", price: 5_000, momentum: 4, overall: 88, rarityName: "Icon", position: "ST" });
  const config = normalizeConfig({ onlySpecialCards: false });
  const list = (rowsByYear, now = NOW, overrides = {}) =>
    createFutggClient({ fetchImpl: fakeFutgg({ rowsByYear }).fetchImpl, now: () => now }).listMomentumCards({ ...config, ...overrides });

  assert.equal((await list({ 27: [row(27, 1)], 26: [row(26, 2)] })).gameYear, "27");
  assert.equal((await list({ 26: [row(26, 2)] })).gameYear, "26", "new season not live yet -> previous game");
  assert.equal((await list({ 28: [row(28, 3)] }, Date.UTC(2027, 10, 1))).gameYear, "28", "next year needs no code change");
  assert.equal((await list({ 25: [row(25, 4)], 27: [row(27, 1)] }, NOW, { gameYear: "25" })).gameYear, "25", "manual pin wins");
  await assert.rejects(list({ 27: [{ id: 1, link: "/players/x" }] }), /changed its momentum card format/);
  await assert.rejects(list({ 27: "error" }), /momentum list failed for FC 27: HTTP 500/);
});

test("price access: a refusal is respected - one probe, then silence until the backoff ends", async () => {
  const cards = POOL.map((itemId, index) => ({ itemId: String(index + 1), href: `https://www.fut.gg/players/1-x/27-${index + 1}/`, gameYear: "27" }));

  for (const status of [401, 403, 429]) {
    let clock = NOW;
    const site = fakeFutgg({ priceStatus: status });
    const client = createFutggClient({ fetchImpl: site.fetchImpl, now: () => clock });
    const first = await client.fetchPricing(cards, "ps5");

    assert.equal(site.requests.length, 1, "exactly one request reaches a site that says no");
    assert.ok(Object.values(first).every((result) => result.ok === false && result.blocked));
    assert.deepEqual(Object.keys(first).sort(), cards.map((card) => card.itemId).sort());

    clock += 9 * 60_000;
    await client.fetchPricing(cards, "ps5");
    assert.equal(site.requests.length, 1, "nothing is sent during the backoff");

    clock += 2 * 60_000;
    await client.fetchPricing(cards, "ps5");
    assert.equal(site.requests.length, 2, "one new probe after the backoff");
  }

  const open = fakeFutgg({});
  const priced = await createFutggClient({ fetchImpl: open.fetchImpl, now: () => NOW }).fetchPricing([...cards, cards[0]], "ps5");
  assert.equal(open.requests.length, cards.length, "each card is priced exactly once");
  assert.ok(Object.values(priced).every((result) => result.ok && result.data.currentPrice === 1_000));
  assert.ok(open.requests.every((path) => path.startsWith("/api/fut/player-prices/27/")));
});

// --- scan loop ----------------------------------------------------------------------

const boardCard = (itemId) => ({
  itemId, href: `https://www.fut.gg/players/9-some-player/27-${itemId}/`, gameYear: "27", name: `Card ${itemId}`,
  playerName: "Some Player", rarity: "Team of the week", position: "ST", overall: 88, tilePrice: 20_000, momentumPercent: 6, momentumCoins: 1_100,
});

function marketFor(outcome) {
  const now = Date.now();
  const sales = [47_250, 47_250, 46_000, 48_000, 47_000, 47_500].map((price, index) => ({ soldDate: iso(now - (index + 1) * 120_000), price }));

  if (outcome === "blocked") {
    return { ok: false, status: 403, blocked: true, error: "FUT.GG is refusing automated price requests." };
  }

  return outcome === "error"
    ? { ok: false, status: 500, error: "HTTP 500" }
    : { ok: true, data: { currentPrice: outcome === "buy" ? 20_000 : 47_000, updatedAt: iso(now), recentSales: sales, liveAuctions: [] } };
}

function fakeClient(script) {
  const stats = { listCalls: 0, active: 0, maxActive: 0 };

  return {
    stats,
    async listMomentumCards() {
      const step = script[Math.min(stats.listCalls, script.length - 1)];
      stats.listCalls += 1;
      stats.active += 1;
      stats.maxActive = Math.max(stats.maxActive, stats.active);
      await (step.gate ?? Promise.resolve());
      stats.active -= 1;

      if (step.fail) {
        throw new Error("board unavailable");
      }

      this.outcomes = step.outcomes;
      return { gameYear: "27", cards: Object.keys(step.outcomes).map(boardCard), rarities: ["Team of the week"], pagesFetched: 1 };
    },
    async fetchPricing(cards) {
      return Object.fromEntries(cards.map((card) => [card.itemId, marketFor(this.outcomes[card.itemId] ?? "error")]));
    },
    async fetchVersionCatalog() {
      return { ok: true, versions: [] };
    },
  };
}

async function makeScanner(script, overrides = {}) {
  const config = normalizeConfig({ minNetProfitCoins: 0, minSalesLastHour: 0, topResults: 3, ...overrides });
  const stateStore = createStateStore(createInitialAppState(config, []));
  const client = fakeClient(script);
  return { scanner: await createScanner({ initialConfig: config, stateStore, client }), stateStore, client, config };
}

const keysOf = (value) => Object.keys(value).sort();

test("scan loop: random scan histories keep the dashboard state well-formed", async () => {
  const histories = [];
  const outcome = gen.pick(["buy", "buy", "reject", "error", "blocked"]);
  forAll(
    gen.array(gen.record({ fail: gen.map(gen.int(0, 9), (roll) => roll === 0), outcomes: gen.record({ 1: outcome, 2: outcome, 3: outcome, 4: outcome, 5: outcome }) }), 1, 6),
    (history) => histories.push(history),
    { runs: 40 },
  );

  for (const history of histories) {
    const { scanner, stateStore, config } = await makeScanner(history);
    const initial = stateStore.getState();
    const alertKeys = new Set();
    let completed = 0;

    for (const step of history) {
      const state = await scanner.runNow();
      completed += step.fail ? 0 : 1;

      assert.deepEqual(keysOf(state), keysOf(initial), "top-level state shape is stable");
      assert.deepEqual(keysOf(state.scanner), keysOf(initial.scanner), "scanner state shape is stable");
      assert.equal(state.scanner.cycleNumber, completed, "a cycle is counted only when it completes");
      assert.ok(state.liveCandidates.length <= config.topResults);
      assert.equal(new Set(state.liveCandidates.map((card) => card.itemId)).size, state.liveCandidates.length);
      assert.ok(state.alertHistory.length <= 20);

      if (step.fail) {
        assert.equal(state.scanner.activePhase, "error");
        assert.match(state.scanner.lastError, /board unavailable/);
        continue;
      }

      assert.equal(state.summary.scanned, state.scannedCards.length);
      // Rejections reused from the previous scan still count as resolved, so the
      // "refused" banner only shows when nothing at all could be priced.
      assert.equal(
        state.scanner.lastError !== null,
        state.scanner.resolvedPricingCount === 0 && Object.values(step.outcomes).includes("blocked"),
      );
      assert.equal(state.scanner.resolvedPricingCount + state.summary.unresolvedPriceChecks, state.scannedCards.length);
      state.liveCandidates.filter((card) => card.boardStatus === "live").forEach((card) => assert.equal(step.outcomes[card.itemId], "buy"));
      state.recentAlerts.forEach((alert) => {
        assert.ok(!alertKeys.has(alert.alertKey));
        alertKeys.add(alert.alertKey);
      });
      buildClientState(state).scannedCards.forEach((card) => assert.ok(!("liveAuctions" in card) && card.recentSales.length === 0));
    }

    await scanner.close();
  }
});

test("scan loop: scans never overlap, and a burst of requests collapses into one extra scan", async () => {
  const outcomes = { 1: "buy" };
  const { scanner, client, stateStore } = await makeScanner([{ outcomes }]);

  await Promise.all([scanner.runNow(), scanner.runNow(), scanner.runNow(), scanner.runNow()]);
  assert.equal(client.stats.maxActive, 1);
  assert.equal(client.stats.listCalls, 2);
  assert.equal(stateStore.getState().scanner.cycleNumber, 2);
  assert.equal(stateStore.getState().alertHistory.length, 1, "still live on the second scan, so no second alert");
});

test("scan loop: recover discards the scan that was stuck; stop leaves nothing scheduled", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const { scanner, stateStore } = await makeScanner([{ gate, outcomes: { 1: "buy" } }, { outcomes: { 2: "buy" } }]);

  const stuck = scanner.runNow();
  await scanner.recover();
  assert.deepEqual(stateStore.getState().scannedCards.map((card) => card.itemId), ["2"]);
  assert.equal(stateStore.getState().scanner.running, true);
  assert.ok(stateStore.getState().scanner.scheduledNextScanAt, "a running scanner always has its next scan scheduled");

  release();
  await stuck;
  assert.deepEqual(stateStore.getState().scannedCards.map((card) => card.itemId), ["2"], "the stale scan must not overwrite newer results");

  await scanner.stop();
  const stopped = stateStore.getState().scanner;
  assert.deepEqual([stopped.running, stopped.status, stopped.scheduledNextScanAt, stopped.nextRefreshAt], [false, "paused", null, null]);
});

// --- local web guard ------------------------------------------------------------------

test("web guard: only this machine's dashboard may change anything", () => {
  const host = gen.pick(["127.0.0.1:4321", "localhost:4321", "[::1]:4321", "evil.example:4321", "192.168.1.9:4321", "", "a b"]);
  const origin = gen.pick([undefined, "http://127.0.0.1:4321", "http://localhost:4321", "https://evil.example", "null", "junk"]);

  forAll(gen.record({ method: gen.pick(["GET", "POST", "DELETE"]), host, origin }), (request) => {
    const loopback = /^(127\.0\.0\.1|localhost|\[::1\]):4321$/.test(request.host);
    const sameSite = request.origin === undefined || request.origin === `http://${request.host}`;

    assert.equal(isTrustedRequest(request), loopback && (request.method === "GET" || sameSite));
  });
});
