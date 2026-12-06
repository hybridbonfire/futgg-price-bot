// Every option lives in one table. Defaults, CLI flags, env names, clamps and the
// public (dashboard-visible) view are all derived from it, so they cannot drift apart.
//
// CLI flag = kebab-case key (pollSeconds -> --poll-seconds).
// Env name = SCREAMING_SNAKE key (pollSeconds -> POLL_SECONDS) unless `env` overrides it.
const INT = { int: true };

const SPEC = {
  host: { type: "string", default: "127.0.0.1", env: "FUTGG_HOST", private: true },
  port: { type: "number", default: 4321, env: "FUTGG_PORT", private: true, ...INT, min: 1, max: 65_535 },
  platform: { type: "string", default: "ps5", lower: true },
  // "auto" follows the yearly FC release; set e.g. "27" to pin it.
  gameYear: { type: "string", default: "auto", lower: true },
  pollSeconds: { type: "number", default: 20, ...INT, min: 5 },
  listSize: { type: "number", default: 24, ...INT, min: 3 },
  topResults: { type: "number", default: 6, ...INT, min: 1 },
  comparisonSales: { type: "number", default: 5, ...INT, min: 3 },
  concurrency: { type: "number", default: 8, ...INT, min: 1, max: 12 },
  fallbackPricingLimit: { type: "number", default: 24, ...INT, min: 0 },
  alertTrackingIntervalCycles: { type: "number", default: 4, ...INT, min: 1 },
  floorClusterWindowCoins: { type: "number", default: 1_000, ...INT, min: 100 },
  floorClusterWindowPercent: { type: "number", default: 0.02, min: 0.005 },
  lookbackSales: { type: "number", default: 12, ...INT, min: 3 },
  lowOutlierRatio: { type: "number", default: 0.75, min: 0.4, max: 0.99 },
  minAuctionWallCount: { type: "number", default: 4, ...INT, min: 1 },
  minEdgeCoins: { type: "number", default: 3_000 },
  minEdgePercent: { type: "number", default: 0.05, min: 0.01 },
  minNetProfitCoins: { type: "number", default: 2_500 },
  minSalesLastHour: { type: "number", default: 2, ...INT, min: 0 },
  maxPriceAgeSeconds: { type: "number", default: 900, ...INT, min: 60 },
  requireBelowRecentFloor: { type: "boolean", default: true },
  onlySpecialCards: { type: "boolean", default: true },
  minOverall: { type: "number", default: 0, ...INT, min: 0, max: 99 },
  maxOverall: { type: "number", default: 99, ...INT, min: 0, max: 99 },
  minPrice: { type: "number", default: 0, ...INT, min: 0 },
  maxPrice: { type: "number", default: 15_000_000, ...INT, min: 0 },
  filterPositions: { type: "list", default: [], cliAliases: ["positions"] },
  onlyPrimaryPositions: { type: "boolean", default: false },
  filterRarities: { type: "list", default: [] },
  // Accepted for backwards compatibility with old launch scripts. There is no
  // browser any more, so these two no longer change behaviour.
  allowPricingScrapeFallback: { type: "boolean", default: true },
  headless: { type: "boolean", default: true },
  autoStart: { type: "boolean", default: true },
  once: { type: "boolean", default: false, private: true },
  // Serve an invented market instead of FUT.GG (npm run demo). Start-up only.
  demo: { type: "boolean", default: false, private: true },
};

const KEYS = Object.keys(SPEC);
const DEFAULTS = Object.fromEntries(KEYS.map((key) => [key, SPEC[key].default]));
const TRUE_WORDS = ["1", "true", "yes", "y", "on"];
const FALSE_WORDS = ["0", "false", "no", "n", "off"];

const toKebab = (key) => key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
const toEnvName = (key) => SPEC[key].env ?? key.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase();
const isBlank = (value) => value === undefined || value === null || value === "";

function parseStringList(value, fallbackValue = []) {
  const entries = Array.isArray(value) ? value : isBlank(value) ? fallbackValue : String(value).split(",");
  return [...new Set(entries.map((entry) => String(entry ?? "").trim()).filter(Boolean))];
}

const PARSERS = {
  number(value, fallbackValue) {
    const parsed = isBlank(value) ? Number.NaN : Number(value);
    return Number.isFinite(parsed) ? parsed : fallbackValue;
  },
  boolean(value, fallbackValue) {
    const word = String(value ?? "").trim().toLowerCase();
    return TRUE_WORDS.includes(word) ? true : FALSE_WORDS.includes(word) ? false : fallbackValue;
  },
  string(value, fallbackValue) {
    return String(value ?? fallbackValue).trim() || fallbackValue;
  },
  list: parseStringList,
};

export function parseCliArgs(argv) {
  const values = {};

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];

    if (!token.startsWith("--")) {
      continue;
    }

    const nextValue = argv[index + 1];
    const hasValue = Boolean(nextValue) && !nextValue.startsWith("--");
    values[token.slice(2)] = hasValue ? nextValue : "true";
    index += hasValue ? 1 : 0;
  }

  return values;
}

export function normalizeConfig(input = {}, base = DEFAULTS) {
  const merged = { ...base, ...input };
  const normalized = {};

  for (const key of KEYS) {
    const spec = SPEC[key];
    let value = PARSERS[spec.type](merged[key], base[key] ?? spec.default);

    if (spec.type === "number") {
      value = spec.int ? Math.round(value) : value;
      value = Math.min(spec.max ?? Infinity, Math.max(spec.min ?? -Infinity, value));
    } else if (spec.lower) {
      value = value.toLowerCase();
    }

    normalized[key] = value;
  }

  // Cross-field rules. Each one only narrows a value using fields that are already
  // final, which is what makes normalizeConfig idempotent.
  normalized.maxOverall = Math.max(normalized.minOverall, normalized.maxOverall);
  normalized.maxPrice = Math.max(normalized.minPrice, normalized.maxPrice);
  normalized.lookbackSales = Math.max(normalized.comparisonSales, normalized.lookbackSales);
  normalized.fallbackPricingLimit = Math.min(normalized.listSize, normalized.fallbackPricingLimit);
  normalized.concurrency = Math.min(
    normalized.concurrency,
    normalized.fallbackPricingLimit || normalized.listSize,
  );

  return normalized;
}

export function loadConfigFromEnvAndCli(argv, env) {
  const cli = parseCliArgs(argv);
  const input = {};

  for (const key of KEYS) {
    const flags = [toKebab(key), ...(SPEC[key].cliAliases ?? [])];
    const cliValue = flags.map((flag) => cli[flag]).find((value) => value !== undefined);
    input[key] = cliValue ?? env[toEnvName(key)];
  }

  return normalizeConfig(input);
}

export function publicConfig(config) {
  return Object.fromEntries(KEYS.filter((key) => !SPEC[key].private).map((key) => [key, config[key]]));
}

export function getDefaultConfig() {
  return { ...DEFAULTS, filterPositions: [], filterRarities: [] };
}
