# Invariants

Every rule the code relies on, what backs it, and where it broke.

**How strong is the evidence?** Nothing here is machine-proved (no Lean, no TLA+). Each rule has one of three levels:

| Level | Meaning |
| --- | --- |
| **Exhaustive** | Checked for every case in a finite domain. A proof for that domain. |
| **Argued + tested** | A short argument from the code, plus a property test over random inputs (300 runs by default; before this was written the suite also passed at 3,000 runs under three different seeds, and under three time zones). |
| **Counterexample** | The rule was false. The failing input is listed, with the fix or the decision to keep the behaviour. |

Run them: `npm test`. More coverage: `PROP_RUNS=5000 npm test`. Replay a failure: `PROP_SEED=<seed> npm test`.

Mutation check: 21 faults (the old bugs below, plus deliberate breaks of the rules) were put into a copy of the project one at a time; the suite failed for all 21.

## Counterexamples found

| # | Rule that was assumed | Input that breaks it | Outcome |
| --- | --- | --- | --- |
| 1 | Saving settings twice gives the same config | `{listSize:3, fallbackPricingLimit:10, concurrency:8}` gave concurrency 8, then 3 on the next save | Fixed: cross-field rules now run on final values |
| 2 | Concurrency is a whole number ≥ 1 | `{fallbackPricingLimit:-5}` gave concurrency −5 | Fixed |
| 3 | minOverall ≤ maxOverall | `{minOverall:150}` gave min 150, max 99 | Fixed |
| 4 | Lookback covers the comparison set | `{lookbackSales:-1}` meant "every sale except the oldest"; any lookback below `comparisonSales` meant no card could ever qualify | Fixed: lookback ≥ comparisonSales |
| 5 | `formatCoins` prints a canonical amount | `formatCoins(999950)` printed `1000K` | Fixed: prints `1M` |
| 6 | A parsed price was a price | `parseCoinValue("5 minutes ago")` is 5,000,000, and the page parser used it for the current price | Fixed at the call site (strict parse). The lenient parser is kept for card tiles and is documented as lenient |
| 7 | A card that qualifies has a fresh price | A price with no readable timestamp counted as fresh | Fixed: fails closed as `stale-price` |
| 8 | Any API payload can be normalized | `{data:{liveAuctions:[null]}}` threw `TypeError` | Fixed |
| 9 | A bigger price move is fetched earlier | `momentumCoins: -100000` scored −40; the largest drops went last | Fixed: uses the size of the move |
| 10 | A card that raises an alert is on the board | Board of 2 holds A, B (still buys, now ranked 3–4). New buys C, D rank 1–2. Board kept A, B; alerts fired for C, D, which were invisible | Fixed: the latest top list is seated first |
| 11 | Alert keys are unique | A card leaving and re-entering within one millisecond reused its key | Fixed: scan timestamps strictly increase |
| 12 | Tests do not depend on the machine | One test expected a UTC+5:30 timestamp; it failed under `TZ=UTC` | Fixed the test |
| 13 | `qualifies` ⇔ no rejection reasons | A profitable card behind an auction wall has `qualifies: true` and reasons `["auction-wall"]` | **Kept by design.** The wall is already priced into the exit. True rule: `qualifies` ⇔ no *hard* reason. `summary.auctionWallCards` can overlap `liveCandidates` |
| 14 | The ranking comparator is consistent | A missing `qualifies` flag made the comparator return `NaN` | Fixed |
| 15 | Low snipes never enter the comparison set | With too few sales left after filtering, the unfiltered set is used | **Kept.** It fails safe: a lower floor means fewer buys. Pinned by a test |
| 16 | Only the user controls the bot | Any web page could POST to `127.0.0.1:4321` and change settings or shut the bot down; a rebinding hostname could read state | Fixed: Host and Origin are checked |
| 17 | A failed scan is reported | `--once` printed "No live candidates" and exited 0 when the scan had failed | Fixed: prints the problem, exits 1 |
| 18 | The site looks the same next year | `26` was hardcoded throughout; on FC 27 the bot scanned 0 cards | Fixed: the game year is discovered at run time |
| 19 | A live card keeps its slot number | Slots compact when a lower slot empties | **Kept.** True rule: cards that stay live keep their relative order |

## Rules that hold

### Money and parsing (`parser.mjs`)

| Rule | Evidence |
| --- | --- |
| Any whole amount printed with separators parses back exactly; `K`/`M` scale by 10³/10⁶ | Argued + tested |
| `formatCoins` output reads back within its rounding step and keeps order | Argued + tested |
| EA tax never raises a price, keeps order, and is 5% to the nearest coin (`round(0.95p)`) | Argued + tested |
| "N units ago" and "in N units" are exact mirror images; an ended auction row lands in the past | Argued + tested |
| Sales and auctions are read back exactly whatever chart labels sit between rows | Argued + tested |
| Median and average lie between min and max and ignore order | Argued + tested |
| Comparable sales are an in-order pick from the lookback window, capped at the target count | Argued + tested (the test restates the definition independently) |
| Live floor is the cheapest BIN; exit ≥ floor; 1 ≤ wall count ≤ listings; order does not matter | Argued + tested |
| `qualifies` ⇔ no hard reason, and each gate (edge, profit, liquidity, freshness, floor) really holds | Argued + tested |
| Exit used for profit ≤ recent floor and ≤ live auction exit (`min` of the two) | Argued + tested |
| Raising the asking price can never turn a reject into a buy (every gate is non-increasing in price) | Argued + tested |
| The buy edge uses only the comparable sales; older sales are context | Argued + tested |

### History and priority (`card-intel.mjs`)

| Rule | Evidence |
| --- | --- |
| `seen = priced + unresolved + unpriced`, `priced = qualified + rejected`; averages are true means; the input store is never mutated | Argued + tested |
| History score is a whole number 0–99; confidence is a whole number 1–99, for any input | Argued + tested (`clamp` then `round`) |
| Fetch order is a reordering of the board, best score first | Argued + tested |

### Config (`config.mjs`)

| Rule | Evidence |
| --- | --- |
| Any input normalizes into the documented ranges | Argued + tested with junk input |
| Normalizing is idempotent | Argued (each cross-field rule only reads final values) + tested |
| Every option round-trips through its CLI flag and its environment variable | Argued (both are generated from one table) + tested |
| The dashboard never receives `host`, `port` or `once` | Tested |

### Board, alerts, cache (`board.mjs`)

| Rule | Evidence |
| --- | --- |
| Never more cards than slots; `boardSlot` = index; one slot per card | **Exhaustive** for every board of up to 3 earlier cards plus a newcomer, 5 states each, 3 board sizes (2,250 boards) + random |
| A card disproved by a successful re-check leaves at once | **Exhaustive** + random |
| Only a card that was on the board can be held, only while unchecked or failed, and only for the retention window | **Exhaustive** + random |
| Every card in the latest top list is on the board; a held card never takes a slot from a live one | **Exhaustive** + random |
| Cards that stay live keep their relative order | **Exhaustive** + random |
| A card alerts when it enters the board and never again while it stays | Argued + tested |
| Presence key ignores price; snapshot key changes with price, momentum (0.1 steps) or platform | Argued + tested |
| A rejection is reused only for the same snapshot, inside the window, for a stable reason, and never becomes reusable again later | Argued + tested |
| Alert outcomes are final; `sold` needs a real later sale ≤ 102% of the alert price; a failed refresh inside the window decides nothing; the two-hour window always closes | Argued + tested |

### FUT.GG client and the yearly rollover (`futgg-client.mjs`)

| Rule | Evidence |
| --- | --- |
| The inferred game year follows the late-September release and never goes backwards | Argued + tested for 2024–2090 |
| Card URLs parse for every two-digit year; nothing depends on a specific year | Argued + tested |
| Unusable rows become `null`, never an exception | Tested with junk |
| The board returns the first matching cards, in order, capped, from one game year, reading at most four pages | Tested against a fake site |
| New game with cards → use it; empty → previous game; changed format → an error that says so | Tested |
| A refused price request is respected: one probe, then no requests until the backoff ends | Tested with a counting fake |

### Scan loop (`scanner.mjs`) and web guard (`web.mjs`)

| Rule | Evidence |
| --- | --- |
| The dashboard state keeps the same shape through any history of scans | Tested over random histories |
| A cycle is counted only when it completes; a failed scan sets `lastError` | Tested |
| Scans never overlap; a burst of requests collapses into one extra scan | Argued (`scanning` flag) + tested |
| A recovered-from scan can never overwrite newer results | Argued (token check after every await) + tested |
| A running scanner always has its next scan scheduled; a stopped one has none | Tested |
| Only loopback Hosts are served; a state-changing request from another origin is refused | Tested over random Host/Origin/method combinations |

## Where the "bugs we fixed" came from

The project has no version history, so past fixes were recovered from the 26 regression tests that already existed. Each became a property:

| Existing regression test | Property that now generalizes it |
| --- | --- |
| parseCoinValue handles FUT price formats | coins: round trip, K/M scaling |
| parsePricesSection ignores chart labels | page text: read back exactly, whatever chart labels sit between rows |
| parseFutureTimeToIso treats expired auction rows as past | time: mirror images around now |
| selectComparableSales filters low snipes | comparable sales: in-order pick, low snipes dropped when enough remain |
| summarizeLiveAuctions … tracks the floor wall | live auctions: floor, exit, wall |
| scoreCandidate marks strong undercuts / rejects rebounds / auction wall caps exit / 24-hour average is context | the six scoring properties |
| createCandidatePresenceKey stays stable; snapshot key changes | keys |
| buildRecentAlerts only emits newly entering cards | alerts |
| shouldReuseRejectedPricing only reuses recent stable rejections | reuse |
| buildDashboardCandidates (four tests) | board: exhaustive + random |
| normalizeConfig clamps; caps concurrency | config: ranges, idempotence |
| rankCardsForPricing / updateCardIntelStore / confidence score | the three history properties |

One original test was removed with its feature (`getHotPathFallbackLimit`: the browser fallback lane no longer exists).
