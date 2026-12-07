# Contributing

Bug reports, fixes and improvements are welcome. Open an issue first for anything larger than a small fix, so the approach can be agreed before you write it.

## Set up

You need Node.js 20 or newer. There is nothing to install.

```bash
git clone https://github.com/hybridbonfire/futgg-price-bot.git
cd futgg-price-bot
npm test
npm run demo
```

`npm run demo` serves the dashboard with invented data, so you can work on the interface without touching FUT.GG.

## Before you open a pull request

1. Run `npm test`. All tests must pass.
2. If you changed a rule, add or update its property test and its row in [docs/invariants.md](docs/invariants.md).
3. If you changed a setting, update [docs/configuration.md](docs/configuration.md).
4. Keep the project free of dependencies. Propose one in an issue before adding it.

Run the property tests harder when you touch scoring or the board:

```bash
PROP_RUNS=5000 npm test
```

A failing property prints its seed. Replay it with `PROP_SEED=<seed> npm test`.

## Where a change belongs

| Change | File |
| --- | --- |
| FUT.GG changed a URL or a response | `src/lib/futgg-client.mjs` only |
| A buy rule or how a card is scored | `src/lib/parser.mjs` |
| Board slots, alerts, the rejection cache | `src/lib/board.mjs` |
| A new setting | The table in `src/lib/config.mjs` |
| The dashboard | `src/ui/` |

## Respect the data source

The bot treats a refusal from FUT.GG as an answer. Pull requests that disguise the client, solve access challenges, rotate addresses, or otherwise work around a refusal will be closed.

Adapters for a data source you are permitted to use are welcome.

## Launchers

The double-click launchers are `Start FUTGG Price Bot.cmd` and `Stop FUTGG Price Bot.cmd` for Windows, and the matching `.command` files for Mac and Linux. Keep each pair doing the same thing, and keep the `.command` files executable:

```bash
git update-index --chmod=+x "Start FUTGG Price Bot.command" "Stop FUTGG Price Bot.command"
```

The `launchers` CI job starts demo mode with each Start launcher, checks the dashboard answers, and stops it with the Stop launcher on Linux, Windows and macOS. Set `FUTGG_NO_BROWSER=1` to run a launcher without opening a browser.
