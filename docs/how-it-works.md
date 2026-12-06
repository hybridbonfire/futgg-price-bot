# How it works

The bot repeats one loop: read the board, price the cards, score them, update the dashboard. A scan is two rounds of requests to FUT.GG.

Measured against the live site on 6 December 2026, reading the board took about 0.4 seconds. The pricing round is not verified against the live site, because FUT.GG currently refuses it.

This page follows one scan from start to finish, then explains the rules that decide what you see.

## One scan, step by step

```mermaid
sequenceDiagram
    participant D as Dashboard (browser)
    participant S as Scanner (your machine)
    participant F as FUT.GG

    S->>F: ask for the momentum board
    F-->>S: cards with tile price and momentum
    Note over S: skip cards rejected moments ago<br/>whose board price has not moved
    S->>F: ask for prices, all cards at once
    F-->>S: recent sales and live auctions<br/>(or a refusal)
    Note over S: score, rank, update the board,<br/>raise alerts for new entries
    S-->>D: push the new state
    Note over S: wait for the rest of the poll interval
```

The scanner asks for prices in one parallel burst, so a scan costs about as long as its slowest request.

The work is split across four files:

| Step | File | What happens |
| --- | --- | --- |
| Read the board | `futgg-client.mjs` | Fetches up to four pages and keeps the first cards that pass your filters |
| Price the cards | `futgg-client.mjs` | One request per card, at most 12 at a time |
| Score | `parser.mjs` | Applies the five buy rules below |
| Board and alerts | `board.mjs` | Seats cards in fixed slots and tracks alerts |

`scanner.mjs` only sequences these steps and owns the timers. `card-intel.mjs` keeps a running history per card for the confidence score.

## The five buy rules

A card qualifies when every rule holds. A rule that fails adds a rejection reason, which the "Latest scan" table shows.

| Rule | Default | Reason shown when it fails |
| --- | --- | --- |
| Edge: live price below the average of comparable sales | 3,000 coins and 5% | `edge-too-small` |
| Floor: live price below the lowest comparable sale | on | `rebounded-above-floor` |
| Profit: conservative exit, minus 5% tax, minus live price | 2,500 coins | `profit-after-tax-too-low` |
| Liquidity: sales in the last hour | 2 | `low-liquidity` |
| Freshness: age of the live price | 900 seconds | `stale-price` |

Two more labels can appear. `insufficient-sales` means fewer than five comparable sales exist, so the card is not scored. `fetch-error` means the price request failed.

### Which sales count as comparable

The bot takes the 12 most recent sales and drops any below 75% of their median. Those are treated as snipes that would not repeat. It then uses the first five that remain.

If fewer than five remain after dropping snipes, it uses the unfiltered sales instead. That choice lowers the floor, so it produces fewer buys, never more.

### How the exit price is chosen

The exit price is what you could realistically sell for. It is the lower of two numbers:

- the lowest comparable sale, and
- the median of the five cheapest live listings.

Example from the test suite: recent sales average 64,600 coins, but four copies are listed at 50,000. The exit price becomes 50,000. After tax that returns 47,500, so a card bought at 45,250 clears only 2,250 and is rejected.

When four or more listings sit near the cheapest one, the card is also tagged `auction-wall`. The tag is information: the wall is already priced into the exit, so a card can carry the tag and still qualify.

### An unknown price age fails closed

A live price with no readable timestamp is treated as stale. The bot will not call a card a buy on a price of unknown age.

## The live board

"Worth checking now" has a fixed number of slots, six by default. The rules aim to keep cards from jumping around between scans.

- A card that stays a buy keeps its place.
- A card that is re-checked and no longer qualifies leaves at once.
- A card that could not be re-checked is held for up to three minutes, then dropped.
- Every card in the newest top list gets a slot before an older, lower-ranked card may keep one.

The last rule exists because an alert must never fire for a card you cannot see.

## Alerts

An alert fires once, when a card enters the board. It does not fire again while the card stays.

The bot then follows each alert for two hours and records one outcome:

| Outcome | Meaning |
| --- | --- |
| `sold` | A sale appeared after the alert at up to 102% of the alert price |
| `stalled` | A listing at that price was still unsold near its expiry, or after 45 minutes |
| `unclear` | Later sales appeared, none near the alert price |
| `expired` | No sale signal in two hours |
| `fetch-error` | Prices could not be refreshed for the whole two hours |

Outcomes are final. Desktop notifications and the alert sound are optional and set per browser.

## When FUT.GG says no

The price endpoint can answer `401`, `403` or `429`. The bot reads any of these as a refusal.

1. The first refused request marks price access as blocked for ten minutes.
2. Every card in that scan is reported as unresolved, without further requests.
3. The status card shows the refusal in amber.
4. After ten minutes the bot sends one probe. If it succeeds, normal scans resume.

A site that refuses therefore receives one price request every ten minutes, whatever the poll interval.

## How the game year is found

FUT.GG puts the game year in every URL, for example `/players/277485-sidiki-cherif/27-50609133/`. The bot never hardcodes it.

1. It infers the year from the date. EA FC launches in late September, so from October the game is next year's number.
2. It asks for that year's board.
3. If the board is empty, the new game is not live yet, so it uses the previous year.

Set `--game-year` to pin a year and skip the inference.

## Where to go next

- [Configuration](configuration.md) lists every setting.
- [Invariants](invariants.md) lists every rule above with the test that checks it.
