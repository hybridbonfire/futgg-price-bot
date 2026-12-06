// The only file that knows how FUT.GG is shaped. It talks to the site's JSON
// endpoints with plain HTTP: no browser, no page scraping.
//
// FUT.GG is rebuilt for every yearly EA FC release. Nothing here hardcodes a game
// year, and every response is shape-checked so a site change fails loudly with a
// message that says what moved (run `npm run doctor` to see which assumption broke).
import { normalizeApiPricing } from "./parser.mjs";

export const BASE_URL = "https://www.fut.gg";
const USER_AGENT = "futgg-price-bot/0.2 (local personal tool)";
const MOMENTUM_HOURS = 6;
const MOMENTUM_MAX_PAGES = 4;
const MOMENTUM_TIMEOUT_MS = 8_000;
const PRICE_TIMEOUT_MS = 3_000;
const VERSIONS_TIMEOUT_MS = 7_000;
const PRICE_BLOCK_BACKOFF_MS = 10 * 60 * 1_000;
const BLOCKED_STATUSES = new Set([401, 403, 429]);
// FUT.GG quality ids for bronze/silver/gold common+rare; excluding them leaves special cards.
const BASE_QUALITY_IDS = [2, 3, 5, 6, 8, 9];
const BASE_RARITY_NAMES = new Set(["common", "rare", "non rare"]);
// EA's position ids, stable across game years.
const POSITION_NAMES = {
  0: "GK", 2: "RWB", 3: "RB", 5: "CB", 7: "LB", 8: "LWB", 10: "CDM", 12: "RM",
  14: "CM", 16: "LM", 18: "CAM", 21: "CF", 23: "RW", 25: "ST", 27: "LW",
};

// ---------------------------------------------------------------------------
// Pure helpers (year-agnostic)
// ---------------------------------------------------------------------------

// EA FC <N> launches in late September of year N-1, so from October the current
// game is next year's number. Returns the two-digit year FUT.GG uses in URLs.
export function inferGameYear(nowTimestamp = Date.now()) {
  const date = new Date(nowTimestamp);
  const year = date.getUTCFullYear() + (date.getUTCMonth() >= 9 ? 1 : 0);
  return String(year % 100).padStart(2, "0");
}

// "/players/277485-sidiki-cherif/27-50609133/" -> { basePlayerEaId, slug, gameYear, itemId }
export function parseItemHref(itemHref) {
  const match = String(itemHref ?? "").match(/\/players\/(\d+)-([^/]+)\/(\d{2})-(\d+)\/?(?:[?#].*)?$/);

  return match
    ? { basePlayerEaId: match[1], slug: match[2], gameYear: match[3], itemId: match[4] }
    : null;
}

export function getPlayerNameFromItemHref(itemHref) {
  const slug = String(itemHref ?? "").match(/\/players\/\d+-([^/]+)\//)?.[1];

  if (!slug) {
    return null;
  }

  return decodeURIComponent(slug)
    .split("-")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

export function getPlayerRootUrlFromItemHref(itemHref) {
  return String(itemHref ?? "").trim().match(/^(https?:\/\/[^/]+\/players\/[^/]+\/)/i)?.[1] ?? null;
}

function normalizeFilterList(values) {
  const entries = Array.isArray(values) ? values : String(values ?? "").split(",");
  return [...new Set(entries.map((entry) => String(entry ?? "").trim()).filter(Boolean))];
}

export function buildMomentumFilters(config = {}) {
  return {
    onlySpecialCards: config.onlySpecialCards !== false,
    minOverall: Number.isFinite(config.minOverall) ? config.minOverall : 0,
    maxOverall: Number.isFinite(config.maxOverall) ? config.maxOverall : 99,
    minPrice: Number.isFinite(config.minPrice) ? config.minPrice : 0,
    maxPrice: Number.isFinite(config.maxPrice) ? config.maxPrice : 15_000_000,
    positions: normalizeFilterList(config.filterPositions),
    onlyPrimaryPositions: Boolean(config.onlyPrimaryPositions),
    rarities: normalizeFilterList(config.filterRarities),
  };
}

export function hasActiveMomentumFilters(filters) {
  return (
    filters.onlySpecialCards === false ||
    filters.minOverall > 0 ||
    filters.maxOverall < 99 ||
    filters.minPrice > 0 ||
    filters.maxPrice < 15_000_000 ||
    filters.positions.length > 0 ||
    filters.onlyPrimaryPositions ||
    filters.rarities.length > 0
  );
}

export function matchesMomentumCard(card, filters) {
  if (filters.onlySpecialCards && card.isSpecial === false) {
    return false;
  }

  if (Number.isFinite(card.overall) && (card.overall < filters.minOverall || card.overall > filters.maxOverall)) {
    return false;
  }

  if (Number.isFinite(card.tilePrice) && (card.tilePrice < filters.minPrice || card.tilePrice > filters.maxPrice)) {
    return false;
  }

  if (filters.positions.length) {
    const playable = filters.onlyPrimaryPositions
      ? [card.position]
      : [card.position, ...(card.alternativePositions ?? [])];

    if (!playable.some((position) => filters.positions.includes(position))) {
      return false;
    }
  }

  if (filters.rarities.length) {
    const raritySource = String(card.rarity ?? card.name ?? "").toLowerCase();

    if (!filters.rarities.some((entry) => raritySource.includes(entry.toLowerCase()))) {
      return false;
    }
  }

  return true;
}

// FUT.GG momentum row -> the card shape the rest of the bot uses. Returns null for
// rows that are missing the fields we cannot work without.
export function mapMomentumCard(raw) {
  const href = raw?.url ? new URL(raw.url, BASE_URL).href : null;
  const parsedHref = parseItemHref(href);

  if (!parsedHref || raw.eaId === undefined || raw.eaId === null) {
    return null;
  }

  const tilePrice = Number.isFinite(raw.currentDbPrice) ? raw.currentDbPrice : null;
  const momentumPercent = Number.isFinite(raw.momentumPercentage) ? raw.momentumPercentage : null;
  const priceBefore =
    tilePrice !== null && momentumPercent !== null && momentumPercent > -100
      ? tilePrice / (1 + momentumPercent / 100)
      : null;
  const playerName = raw.commonName || getPlayerNameFromItemHref(href);
  const rarity = raw.rarityName ?? null;
  const overall = Number.isFinite(raw.overall) ? raw.overall : null;

  return {
    href,
    itemId: String(raw.eaId),
    gameYear: parsedHref.gameYear,
    name: [playerName, rarity, overall === null ? null : `${overall} OVR`].filter(Boolean).join(" "),
    playerName,
    overall,
    rarity,
    isSpecial:
      typeof raw.isSpecial === "boolean" ? raw.isSpecial : !BASE_RARITY_NAMES.has(String(rarity ?? "").toLowerCase()),
    imageSrc: raw.cardImageUrl ?? raw.imageUrl ?? null,
    position: raw.position ?? null,
    alternativePositions: Array.isArray(raw.alternativePositions)
      ? raw.alternativePositions.filter((position) => typeof position === "string")
      : [],
    ggRating: Number.isFinite(raw.ggr?.score) ? raw.ggr.score : null,
    tilePrice,
    momentumPercent,
    momentumCoins: priceBefore === null ? null : Math.round(tilePrice - priceBefore),
  };
}

export function mapVersionCatalog(payload, gameYear) {
  const rows = Array.isArray(payload?.data) ? payload.data : [];

  return rows
    .filter((row) => String(row.game) === String(gameYear) && row.url && row.eaId !== undefined)
    .map((row) => ({
      itemId: String(row.eaId),
      href: new URL(row.url, BASE_URL).href,
      playerName: row.commonName ?? null,
      overall: Number.isFinite(row.overall) ? row.overall : null,
      rarity: row.rarity?.name ?? row.rarityName ?? null,
      primaryPosition: typeof row.position === "string" ? row.position : POSITION_NAMES[row.position] ?? null,
    }));
}

// ---------------------------------------------------------------------------
// HTTP client
// ---------------------------------------------------------------------------

export function createFutggClient({ fetchImpl = globalThis.fetch, now = Date.now, userAgent = USER_AGENT } = {}) {
  let priceBlockedUntil = 0;
  let priceAccessConfirmed = false;

  async function getJson(pathAndQuery, timeoutMs) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchImpl(`${BASE_URL}${pathAndQuery}`, {
        headers: { accept: "application/json", "user-agent": userAgent },
        signal: controller.signal,
      });

      if (!response.ok) {
        return { ok: false, status: response.status, error: `HTTP ${response.status}` };
      }

      return { ok: true, status: response.status, json: await response.json() };
    } catch (error) {
      const message = controller.signal.aborted
        ? `timed out after ${timeoutMs}ms`
        : error instanceof Error
          ? error.message
          : String(error);
      return { ok: false, status: null, error: message };
    } finally {
      clearTimeout(timeout);
    }
  }

  async function fetchMomentumPage(gameYear, config, page) {
    const params = new URLSearchParams({ game: gameYear, platform: config.platform, page: String(page) });

    if (config.onlySpecialCards !== false) {
      params.set("excluded_quality_id", BASE_QUALITY_IDS.join(","));
    }

    const result = await getJson(`/api/fut/players/v2/momentum/${MOMENTUM_HOURS}/?${params}`, MOMENTUM_TIMEOUT_MS);

    if (!result.ok) {
      throw new Error(`FUT.GG momentum list failed for FC ${gameYear}: ${result.error}.`);
    }

    if (!Array.isArray(result.json?.data)) {
      throw new Error("FUT.GG changed its momentum list format (expected a `data` array). Run `npm run doctor`.");
    }

    return result.json;
  }

  // Returns the first `listSize` board cards that pass the filters, in board order.
  async function listMomentumCards(config) {
    const filters = buildMomentumFilters(config);
    const inferredYear = inferGameYear(now());
    const candidateYears =
      config.gameYear && config.gameYear !== "auto"
        ? [String(config.gameYear).padStart(2, "0")]
        : [inferredYear, String((Number(inferredYear) + 99) % 100).padStart(2, "0")];

    for (const gameYear of candidateYears) {
      const cards = [];
      const rarities = new Set();
      let rowsSeen = 0;
      let unreadableRows = 0;
      let pagesFetched = 0;

      for (let page = 1; page !== null && pagesFetched < MOMENTUM_MAX_PAGES && cards.length < config.listSize; ) {
        const payload = await fetchMomentumPage(gameYear, config, page);
        pagesFetched += 1;

        for (const raw of payload.data) {
          const card = mapMomentumCard(raw);
          rowsSeen += 1;

          if (!card || card.gameYear !== gameYear) {
            unreadableRows += 1;
            continue;
          }

          if (card.rarity) {
            rarities.add(card.rarity);
          }

          if (matchesMomentumCard(card, filters)) {
            cards.push(card);
          }
        }

        page = Number.isInteger(payload.next) ? payload.next : null;
      }

      if (rowsSeen > 0 && unreadableRows === rowsSeen) {
        throw new Error(
          "FUT.GG changed its momentum card format (expected `eaId` and a `/players/<id>-<slug>/<yy>-<id>/` url). Run `npm run doctor`.",
        );
      }

      // An empty board for the newest year means that game is not live yet: try the previous one.
      if (rowsSeen > 0 || gameYear === candidateYears.at(-1)) {
        return { gameYear, cards: cards.slice(0, config.listSize), rarities: [...rarities], pagesFetched };
      }
    }

    return { gameYear: candidateYears[0], cards: [], rarities: [], pagesFetched: 0 };
  }

  function blockedResult() {
    const retryAt = new Date(priceBlockedUntil).toISOString().slice(11, 16);

    return {
      ok: false,
      status: 403,
      blocked: true,
      error: `FUT.GG is refusing automated price requests. Not asking again until ${retryAt} UTC.`,
    };
  }

  async function fetchPrice(card, platform) {
    const gameYear = card.gameYear ?? parseItemHref(card.href)?.gameYear;

    if (!gameYear || !card.itemId) {
      return { ok: false, status: null, error: `Cannot tell which game year ${card.itemId ?? card.name} belongs to.` };
    }

    const result = await getJson(
      `/api/fut/player-prices/${gameYear}/${card.itemId}/?platform=${encodeURIComponent(platform)}`,
      PRICE_TIMEOUT_MS,
    );

    if (result.ok) {
      priceAccessConfirmed = true;
      return { ok: true, data: normalizeApiPricing(result.json) };
    }

    if (BLOCKED_STATUSES.has(result.status)) {
      priceAccessConfirmed = false;
      priceBlockedUntil = now() + PRICE_BLOCK_BACKOFF_MS;
      return blockedResult();
    }

    return { ok: false, status: result.status, error: `FUT.GG price API failed for ${card.itemId}: ${result.error}.` };
  }

  // Prices every card in one parallel burst. If FUT.GG refuses automated access the
  // refusal is respected: one probe, then no price requests at all until the backoff ends.
  async function fetchPricing(cards, platform, { concurrency = 12 } = {}) {
    const uniqueCards = [...new Map(cards.filter((card) => card?.itemId).map((card) => [card.itemId, card])).values()];
    const results = {};
    let queue = uniqueCards;

    if (queue.length && now() >= priceBlockedUntil && !priceAccessConfirmed) {
      results[queue[0].itemId] = await fetchPrice(queue[0], platform);
      queue = queue.slice(1);
    }

    if (now() < priceBlockedUntil) {
      for (const card of uniqueCards) {
        results[card.itemId] ??= blockedResult();
      }

      return results;
    }

    let cursor = 0;
    const worker = async () => {
      while (cursor < queue.length) {
        const card = queue[cursor];
        cursor += 1;
        results[card.itemId] = now() < priceBlockedUntil ? blockedResult() : await fetchPrice(card, platform);
      }
    };

    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, queue.length)) }, worker));
    return results;
  }

  async function fetchVersionCatalog(card) {
    const parsed = parseItemHref(card.href);

    if (!parsed) {
      return { ok: false, status: null, error: `Cannot read the player id from ${card.href}.` };
    }

    const result = await getJson(
      `/api/fut/players/v2/all-versions/${parsed.basePlayerEaId}/?game=${parsed.gameYear}`,
      VERSIONS_TIMEOUT_MS,
    );

    return result.ok
      ? { ok: true, versions: mapVersionCatalog(result.json, parsed.gameYear) }
      : { ok: false, status: result.status, error: `FUT.GG versions list failed: ${result.error}.` };
  }

  return { listMomentumCards, fetchPricing, fetchVersionCatalog };
}
