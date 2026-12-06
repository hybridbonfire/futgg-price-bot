import { mkdir, appendFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

function parseArg(name, fallbackValue) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1 || !process.argv[index + 1]) {
    return fallbackValue;
  }

  return process.argv[index + 1];
}

function compactCard(card) {
  return {
    rank: card.rank ?? null,
    name: card.name ?? null,
    price: card.currentPrice ?? null,
    net: card.conservativeNetProfit ?? null,
    sales60m: card.salesLastHour ?? null,
    wall: `${card.liveAuctionFloorClusterCount ?? 0}/${card.liveAuctionListingCount ?? 0}`,
    priceAgeSeconds: card.priceAgeSeconds ?? null,
  };
}

async function sampleState(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error("state request timed out")), 8_000);

  try {
    const response = await fetch(url, {
      cache: "no-store",
      signal: controller.signal,
    });
    const payload = await response.json();

    return {
      sampledAt: new Date().toISOString(),
      ok: true,
      scanner: {
        status: payload.scanner?.status ?? null,
        running: payload.scanner?.running ?? null,
        cycle: payload.scanner?.cycleNumber ?? null,
        generatedAt: payload.scanner?.generatedAt ?? null,
        nextRefreshAt: payload.scanner?.nextRefreshAt ?? null,
        lastScanDurationMs: payload.scanner?.lastScanDurationMs ?? null,
        lastScanProfileMs: payload.scanner?.lastScanProfileMs ?? null,
        lastPricingStats: payload.scanner?.lastPricingStats ?? null,
        lastError: payload.scanner?.lastError ?? null,
      },
      config: {
        pollSeconds: payload.config?.pollSeconds ?? null,
        listSize: payload.config?.listSize ?? null,
        fallbackPricingLimit: payload.config?.fallbackPricingLimit ?? null,
        minSalesLastHour: payload.config?.minSalesLastHour ?? null,
      },
      summary: payload.summary ?? null,
      liveCandidates: (payload.liveCandidates ?? []).map(compactCard),
      recentAlerts: (payload.recentAlerts ?? []).map(compactCard),
    };
  } catch (error) {
    return {
      sampledAt: new Date().toISOString(),
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timeout);
  }
}

const url = parseArg("url", "http://127.0.0.1:4321/api/state");
const outputPath = resolve(parseArg("output", "work/logs/monitor-state.jsonl"));
const intervalMs = Math.max(5_000, Number(parseArg("interval-ms", "30000")));
const durationMs = Math.max(intervalMs, Number(parseArg("duration-ms", String(30 * 60 * 1000))));
const startedAt = Date.now();

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(
  outputPath,
  `${JSON.stringify({
    type: "monitor-start",
    startedAt: new Date(startedAt).toISOString(),
    url,
    intervalMs,
    durationMs,
  })}\n`,
);

async function writeSample() {
  await appendFile(outputPath, `${JSON.stringify(await sampleState(url))}\n`);
}

await writeSample();

const timer = setInterval(async () => {
  await writeSample();

  if (Date.now() - startedAt >= durationMs) {
    clearInterval(timer);
    await appendFile(
      outputPath,
      `${JSON.stringify({
        type: "monitor-finish",
        finishedAt: new Date().toISOString(),
      })}\n`,
    );
  }
}, intervalMs);
