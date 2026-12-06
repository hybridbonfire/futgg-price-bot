# Configuration

Every setting can be given three ways. The dashboard covers the common ones; flags and environment variables cover all of them.

| Way | Example | Lasts |
| --- | --- | --- |
| Dashboard | Settings, then Save | Until the bot stops |
| Flag | `npm start -- --poll-seconds 30` | That run |
| Environment variable | `POLL_SECONDS=30 npm start` | That run |

## How names map

The flag is the setting name in kebab case. The environment variable is the same name in upper snake case.

| Setting | Flag | Environment variable |
| --- | --- | --- |
| `pollSeconds` | `--poll-seconds` | `POLL_SECONDS` |
| `minEdgeCoins` | `--min-edge-coins` | `MIN_EDGE_COINS` |
| `host` | `--host` | `FUTGG_HOST` |
| `port` | `--port` | `FUTGG_PORT` |

`host` and `port` are the only two whose variable has a prefix. A flag wins over a variable.

True or false settings accept `true`, `false`, `1`, `0`, `yes`, `no`, `on` and `off`. List settings take commas: `--filter-positions ST,CAM`.

Values outside a setting's range are moved to the nearest allowed value. A value that cannot be read falls back to the default.

## Scanning

| Setting | Default | What it does |
| --- | --- | --- |
| `platform` | `ps5` | Market to read: `ps5`, `xbox` or `pc` |
| `gameYear` | `auto` | EA FC year, such as `27`. `auto` follows the date |
| `pollSeconds` | `20` | Seconds between scans. Minimum 5 |
| `listSize` | `24` | Cards taken from the board each scan. Minimum 3 |
| `topResults` | `6` | Slots under "Worth checking now" |
| `concurrency` | `8` | Price requests in flight at once. Maximum 12 |

## Which cards to scan

| Setting | Default | What it does |
| --- | --- | --- |
| `onlySpecialCards` | `true` | Skip base gold, silver and bronze cards |
| `minOverall`, `maxOverall` | `0`, `99` | Rating range |
| `minPrice`, `maxPrice` | `0`, `15000000` | Board price range in coins |
| `filterPositions` | none | Keep only these positions, such as `ST,CAM` |
| `onlyPrimaryPositions` | `false` | Match the main position only, not alternates |
| `filterRarities` | none | Keep rarities whose name contains one of these |

## What counts as a buy

| Setting | Default | What it does |
| --- | --- | --- |
| `minEdgeCoins` | `3000` | Least gap between average recent sale and live price |
| `minEdgePercent` | `0.05` | The same gap as a fraction. `0.05` is 5% |
| `minNetProfitCoins` | `2500` | Least profit after the 5% EA tax |
| `minSalesLastHour` | `2` | Least number of sales in the last hour |
| `maxPriceAgeSeconds` | `900` | Oldest live price that still counts. Minimum 60 |
| `requireBelowRecentFloor` | `true` | Live price must be below the lowest comparable sale |

## Advanced scoring

| Setting | Default | What it does |
| --- | --- | --- |
| `comparisonSales` | `5` | How many recent sales form the comparison. Minimum 3 |
| `lookbackSales` | `12` | How many recent sales to pick them from |
| `lowOutlierRatio` | `0.75` | Sales below this share of the median are ignored as snipes |
| `minAuctionWallCount` | `4` | Listings near the floor that count as a wall |
| `floorClusterWindowCoins` | `1000` | "Near the floor" in coins |
| `floorClusterWindowPercent` | `0.02` | "Near the floor" as a fraction. The larger window applies |
| `alertTrackingIntervalCycles` | `4` | Re-check open alerts every this many scans |

## Server and start-up

These apply when the bot starts. The dashboard cannot change them.

| Setting | Default | What it does |
| --- | --- | --- |
| `host` | `127.0.0.1` | Address the dashboard server listens on |
| `port` | `4321` | Port the dashboard server listens on |
| `autoStart` | `true` | Begin scanning as soon as the server is up |
| `once` | `false` | Run one scan, print it, and exit |
| `demo` | `false` | Use the invented market. Sends nothing to FUT.GG |

Keep `host` on `127.0.0.1` unless you mean to expose the dashboard to your network. The dashboard has no login.

## Settings kept for old scripts

Three settings from the browser-based version are still accepted so old launch scripts keep working.

| Setting | Effect now |
| --- | --- |
| `headless` | None |
| `allowPricingScrapeFallback` | None |
| `fallbackPricingLimit` | Only caps `concurrency` when set below it |

## Recipes

Scan fewer, pricier cards every 30 seconds:

```bash
npm start -- --poll-seconds 30 --list-size 12 --min-price 50000
```

Strikers and attacking midfielders rated 88 or more, on PC:

```bash
npm start -- --platform pc --filter-positions ST,CAM --min-overall 88
```

Try stricter buy rules against the demo market:

```bash
npm run demo -- --min-net-profit-coins 10000 --min-sales-last-hour 4
```
