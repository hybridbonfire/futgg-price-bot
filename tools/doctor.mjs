// Checks every assumption this bot makes about FUT.GG against the live site.
// Run it when the dashboard stops showing cards, and after each yearly EA FC release:
//
//   npm run doctor
//
// It normally sends three requests and exits non-zero if the board cannot be read.
import { createFutggClient, inferGameYear } from "../src/lib/futgg-client.mjs";
import { loadConfigFromEnvAndCli } from "../src/lib/config.mjs";

const config = loadConfigFromEnvAndCli(process.argv.slice(2), process.env);
const client = createFutggClient();
const report = (ok, label, detail) => console.log(`${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` - ${detail}` : ""}`);
let healthy = true;

console.log(`Expected game year from today's date: FC ${inferGameYear()} (setting: ${config.gameYear})`);

try {
  const startedAt = Date.now();
  const board = await client.listMomentumCards(config);
  const card = board.cards[0];

  report(true, "momentum board", `FC ${board.gameYear}, ${board.cards.length} cards in ${Date.now() - startedAt}ms`);

  if (board.gameYear !== inferGameYear() && config.gameYear === "auto") {
    report(true, "game year", `FC ${inferGameYear()} has no cards yet, using FC ${board.gameYear}`);
  }

  if (!card) {
    report(false, "board cards", "the board is empty for the current filters");
    healthy = false;
  } else {
    const missing = ["itemId", "href", "name", "tilePrice", "momentumPercent", "rarity", "position", "overall"].filter(
      (field) => card[field] === null || card[field] === undefined,
    );
    report(missing.length === 0, "card fields", missing.length ? `missing: ${missing.join(", ")}` : card.name);

    const price = (await client.fetchPricing([card], config.platform))[card.itemId];
    report(
      price.ok,
      "price history (recent sales + live auctions)",
      price.ok
        ? `${price.data.recentSales.length} sales, ${price.data.liveAuctions.length} live auctions`
        : `${price.error} Without this the bot cannot score cards.`,
    );

    const versions = await client.fetchVersionCatalog(card);
    report(versions.ok, "player versions (EA search hints)", versions.ok ? `${versions.versions.length} versions` : versions.error);
  }
} catch (error) {
  report(false, "momentum board", error instanceof Error ? error.message : String(error));
  healthy = false;
}

process.exitCode = healthy ? 0 : 1;
