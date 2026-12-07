# FUT.GG Price Bot

A local dashboard for EA FC Ultimate Team traders. It watches the FUT.GG momentum board and flags cards whose live price sits well below their recent sales, after EA tax.

It never buys anything. It runs on your own machine with Node.js and nothing else to install.

[![Tests](https://github.com/hybridbonfire/futgg-price-bot/actions/workflows/test.yml/badge.svg)](https://github.com/hybridbonfire/futgg-price-bot/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node 20+](https://img.shields.io/badge/node-20%2B-brightgreen.svg)
![Dependencies: none](https://img.shields.io/badge/dependencies-none-brightgreen.svg)

![The dashboard showing three buy candidates above the table of scanned cards](docs/images/dashboard-light.png)

*The cards, tile prices and momentum come from the FUT.GG momentum board on 7 December 2026. The sales, auctions and buy verdicts are invented by demo mode, because FUT.GG refuses price data. `npm run demo` itself shows invented players.*

> [!WARNING]
> **Live scoring does not work today.** FUT.GG refuses sales and auction data to automated clients, and the bot does not work around that. Against the live site you get the momentum board and a "refused" message, with no buy candidates.
>
> Demo mode shows the full dashboard. See [Price data is refused](#price-data-is-refused-by-futgg).

## Install

The bot runs on Windows and macOS, and on Linux from a terminal. It needs [Node.js](https://nodejs.org) 20 or newer and nothing else.

To install without a terminal, follow [Install on Windows or Mac](docs/install.md). You download a ZIP and double-click **Start FUTGG Price Bot** to open the dashboard.

| | Windows | Mac |
| --- | --- | --- |
| Start | `Start FUTGG Price Bot.cmd` | `Start FUTGG Price Bot.command` |
| Stop | `Stop FUTGG Price Bot.cmd` | `Stop FUTGG Price Bot.command` |
| Demo mode | `"Start FUTGG Price Bot.cmd" demo` | `./"Start FUTGG Price Bot.command" demo` |

## Try it in one minute from a terminal

1. Get the code.

   ```bash
   git clone https://github.com/hybridbonfire/futgg-price-bot.git
   cd futgg-price-bot
   ```

2. Start demo mode. It sends nothing to FUT.GG.

   ```bash
   npm run demo
   ```

3. Open <http://127.0.0.1:4321>.

You should see a blue **Demo data** badge and three cards under "Worth checking now". Press `Ctrl+C` in the terminal to stop.

## Run it against FUT.GG

1. Check what FUT.GG allows right now.

   ```bash
   npm run doctor
   ```

   Output from 6 December 2026:

   ```text
   Expected game year from today's date: FC 27 (setting: auto)
   ok    momentum board - FC 27, 24 cards in 899ms
   ok    card fields - Dujon Sterling Team of the week 80 OVR
   FAIL  price history (recent sales + live auctions) - FUT.GG is refusing automated price requests. Not asking again until 22:23 UTC. Without this the bot cannot score cards.
   ok    player versions (EA search hints) - 2 versions
   ```

2. Start the bot.

   ```bash
   npm start
   ```

3. Open <http://127.0.0.1:4321>.

The Start launcher for your system does steps 2 and 3 for you.

To stop the bot, open **Settings** and choose **Shut down**, or press `Ctrl+C`.

## What the dashboard shows

| Area | What it tells you |
| --- | --- |
| Top bar | Connection, seconds to the next scan, and Scan now, Pause or Start, Settings |
| Status card | What the bot is doing, progress of the scan, and any scan problem in amber |
| Worth checking now | Cards that pass every buy rule, with the numbers behind the call |
| Latest scan | Every scanned card and the reason it was rejected |
| Alert history | Cards that entered the list earlier |

Each candidate card shows the live price, the recent-sales floor, the expected exit price, and the profit after tax. It also gives an **EA search** hint: the fewest in-game filters that find that exact card.

Settings open in a side drawer and save to the running bot at once.

![The settings drawer open over the dashboard](docs/images/settings.png)

A dark theme is included.

![The dashboard in the dark theme](docs/images/dashboard-dark.png)

## When a card counts as a buy

A card is listed only when all five rules hold. Each rule has a setting.

1. The live price is at least 3,000 coins and 5% below the average of recent comparable sales.
2. The live price is below the lowest of those sales.
3. Selling at a conservative exit price leaves at least 2,500 coins after the 5% EA tax.
4. At least 2 copies sold in the last hour.
5. The live price is at most 15 minutes old.

The exit price is the lower of two numbers: the recent-sales floor and the median of the cheapest live listings. A wall of cheap listings therefore lowers the expected profit.

[How it works](docs/how-it-works.md) explains the scan, the scoring and the alerts in full.

## Commands

| Command | What it does |
| --- | --- |
| `npm run demo` | Dashboard with invented data. Sends nothing to FUT.GG |
| `npm start` | Dashboard against FUT.GG, scanning every 20 seconds |
| `npm run once` | One scan printed to the terminal. Exits 1 on a scan problem |
| `npm run doctor` | Checks each assumption about FUT.GG. Normally three requests |
| `npm test` | 66 unit and property tests. No network |

Every setting is also a flag and an environment variable. `--poll-seconds 30` and `POLL_SECONDS=30` do the same thing. [Configuration](docs/configuration.md) lists them all.

## Price data is refused by FUT.GG

These facts were checked on 6 December 2026.

- FUT.GG's `robots.txt` disallows `/api/*` for automated clients.
- The price endpoint answers `403` to plain HTTP requests and to an automated browser.
- The momentum board and the player-versions list still answer normally.

The bot treats a refusal as an answer. It sends one price request, reports the refusal on the dashboard, and sends no more for ten minutes. It does not disguise itself, solve challenges, or rotate addresses, and changes that do so will not be merged.

To use live scoring you need a source of sales and auction data that you are permitted to use, such as access agreed with FUT.GG. The client that would talk to it is one file: `src/lib/futgg-client.mjs`.

## Each new EA FC release

FUT.GG rebuilds its site for every yearly game, so the bot avoids fixed assumptions.

- The bot works out the game year from the date and confirms it against the site. Before a new game has cards, it uses the previous one. Pin it with `--game-year 27`.
- Everything that knows FUT.GG's shape is in one file, `src/lib/futgg-client.mjs`.
- If a response format changes, the scan fails with a message that names what moved. `npm run doctor` shows which assumption broke.

## Project layout

| Path | Purpose |
| --- | --- |
| `src/server.mjs` | Local web server and dashboard API |
| `src/lib/scanner.mjs` | The scan loop and its timers |
| `src/lib/futgg-client.mjs` | All FUT.GG requests and response mapping |
| `src/lib/parser.mjs`, `board.mjs`, `card-intel.mjs` | Scoring rules, live board and alerts, per-card history |
| `src/lib/config.mjs` | One table that defines every option |
| `src/lib/demo-client.mjs` | The invented market behind demo mode |
| `src/ui/` | The dashboard: one HTML file, one stylesheet, one script |
| `test/` | Unit tests and property tests |
| `Start FUTGG Price Bot.*`, `Stop FUTGG Price Bot.*` | Double-click launchers: `.cmd` for Windows, `.command` for Mac |
| `tools/` | `doctor.mjs` and a state sampler |
| `docs/` | How it works, configuration, invariants, images |

## Tests

```bash
npm test
```

```text
ℹ tests 66
ℹ pass 66
ℹ fail 0
```

25 tests are worked examples. The other 41 are property tests: each states a rule and checks it against hundreds of random inputs. [Invariants](docs/invariants.md) lists every rule, the 19 cases where a rule turned out to be false, and what was done about each.

## Safety

- By default the server listens on `127.0.0.1` only. It refuses requests addressed to another host name and changes that come from another website.
- The bot reads prices. It cannot log in to EA, list cards or buy cards.
- Coin trading carries risk. A card on the list is a prompt to check the market yourself.

## Disclaimer

This is an unofficial project. It is not affiliated with, endorsed by, or supported by FUT.GG or Electronic Arts. "EA SPORTS FC" and "Ultimate Team" are trademarks of their owners.

You are responsible for using it within the terms of any site you point it at.

## License

[MIT](LICENSE). Contributions are welcome: see [Contributing](CONTRIBUTING.md).
