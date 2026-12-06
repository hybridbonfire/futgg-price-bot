// A stand-in for FUT.GG that invents a small market, so the dashboard can be tried
// (and screenshotted) without sending a single request. Start it with `npm run demo`.
//
// Every player, price and sale here is fictional. Each card follows one scripted
// market story, chosen so that every outcome the scoring rules can produce shows up.
import { buildMomentumFilters, inferGameYear, matchesMomentumCard } from "./futgg-client.mjs";

// name, position, overall, rarity, price, market story
const PLAYERS = [
  ["Alex Rivera", "ST", 91, "Spotlight", 84_000, "buy"],
  ["Mina Okafor", "CAM", 89, "Legends", 212_000, "buy"],
  ["Jonas Weller", "CB", 87, "Weekly XI", 31_500, "flicker"],
  ["Sofia Lindqvist", "LW", 90, "Rising Stars", 146_000, "wall"],
  ["Tariq Benali", "CDM", 86, "Weekly XI", 22_750, "rebound"],
  ["Lucia Ferrant", "RB", 85, "Spotlight", 18_250, "thin"],
  ["Kenji Morita", "CM", 88, "Legends", 67_000, "stale"],
  ["Elias Brandt", "GK", 87, "Rising Stars", 40_500, "small-edge"],
  ["Noor Haddad", "RW", 89, "Spotlight", 98_500, "rebound"],
  ["Mateo Quiroga", "LB", 84, "Weekly XI", 14_000, "few-sales"],
  ["Ines Carvalho", "ST", 86, "Rising Stars", 27_250, "error"],
  ["Viktor Sandahl", "RM", 85, "Weekly XI", 16_500, "small-edge"],
];
const RARITY_COLORS = { Spotlight: "#7c3aed", Legends: "#b45309", "Weekly XI": "#171717", "Rising Stars": "#0f766e" };
const round250 = (value) => Math.max(250, Math.round(value / 250) * 250);

function placeholderCardImage(overall, position, rarity) {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="192" viewBox="0 0 144 192">` +
    `<path d="M16 8h112l8 16v120l-64 40L8 144V24z" fill="${RARITY_COLORS[rarity] ?? "#171717"}"/>` +
    `<text x="72" y="84" font-family="sans-serif" font-size="46" font-weight="700" fill="#fff" text-anchor="middle">${overall}</text>` +
    `<text x="72" y="116" font-family="sans-serif" font-size="20" fill="#fff" fill-opacity=".8" text-anchor="middle">${position}</text>` +
    `</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function createDemoClient({ now = Date.now } = {}) {
  let scanCount = 0;
  const gameYear = inferGameYear(now());
  const iso = (timestamp) => new Date(timestamp).toISOString();

  function buildCard([playerName, position, overall, rarity, price, story], index) {
    const itemId = String(90_000_001 + index);
    const slug = playerName.toLowerCase().replace(/\s+/g, "-");
    // Prices drift a little every scan so the board visibly updates.
    const drift = 1 + Math.sin(scanCount * 0.9 + index) * 0.01;
    const momentumPercent = Number((4 + ((index * 37) % 140) / 10).toFixed(2));
    const tilePrice = round250(price * drift);

    return {
      href: `https://example.com/players/${1_000 + index}-${slug}/${gameYear}-${itemId}/`,
      itemId,
      gameYear,
      name: `${playerName} ${rarity} ${overall} OVR`,
      playerName,
      overall,
      rarity,
      isSpecial: true,
      imageSrc: placeholderCardImage(overall, position, rarity),
      position,
      alternativePositions: [],
      ggRating: null,
      tilePrice,
      momentumPercent,
      momentumCoins: Math.round(tilePrice - tilePrice / (1 + momentumPercent / 100)),
      story,
    };
  }

  function marketFor(card) {
    const timestamp = now();
    const base = card.tilePrice;
    // "flicker" is a buy on most scans and a rebound on some, so alerts come and go.
    const story = card.story === "flicker" ? (scanCount % 5 === 4 ? "rebound" : "buy") : card.story;

    if (story === "error") {
      return { ok: false, status: 503, error: "Demo: this card's price request failed." };
    }

    const saleFactors = story === "small-edge" ? [1.03, 1.02, 1.04, 1.02, 1.03, 1.02] : [1.34, 1.31, 1.3, 1.36, 1.29, 1.33, 1.27];
    const minutesApart = story === "thin" ? 190 : 7;
    const recentSales = saleFactors.slice(0, story === "few-sales" ? 3 : saleFactors.length).map((factor, index) => ({
      soldDate: iso(timestamp - (index * minutesApart + 2) * 60_000),
      price: round250(base * factor),
    }));
    const binFactors = story === "wall" ? [1.02, 1.02, 1.02, 1.03, 1.03, 1.2] : [1.28, 1.3, 1.31];

    return {
      ok: true,
      data: {
        currentPrice: story === "rebound" ? round250(base * 1.31) : base,
        updatedAt: iso(timestamp - (story === "stale" ? 3_600_000 : 20_000)),
        recentSales,
        liveAuctions: binFactors.map((factor, index) => ({
          buyNowPrice: round250(base * factor),
          startingBid: round250(base * factor) - 250,
          endDate: iso(timestamp + (index + 2) * 9 * 60_000),
        })),
      },
    };
  }

  return {
    async listMomentumCards(config) {
      scanCount += 1;
      const filters = buildMomentumFilters(config);
      const cards = PLAYERS.map(buildCard).filter((card) => matchesMomentumCard(card, filters));

      return {
        gameYear,
        cards: cards.slice(0, config.listSize),
        rarities: Object.keys(RARITY_COLORS),
        pagesFetched: 1,
      };
    },

    async fetchPricing(cards) {
      return Object.fromEntries(cards.map((card) => [card.itemId, marketFor(card)]));
    },

    // Gives each player a second special version, sometimes with the same rarity,
    // so the EA search hints show their different forms.
    async fetchVersionCatalog(card) {
      const sameRarity = Number(card.itemId) % 3 === 0;

      return {
        ok: true,
        versions: [
          { itemId: card.itemId, href: card.href, playerName: card.playerName, overall: card.overall, rarity: card.rarity, primaryPosition: card.position },
          { itemId: `${card.itemId}-b`, href: `${card.href}b/`, playerName: card.playerName, overall: card.overall - 3, rarity: sameRarity ? card.rarity : "Legends", primaryPosition: sameRarity ? "CM" : card.position },
          { itemId: `${card.itemId}-c`, href: `${card.href}c/`, playerName: card.playerName, overall: card.overall - 9, rarity: "Rare", primaryPosition: card.position },
        ],
      };
    },
  };
}
