import test from "node:test";
import assert from "node:assert/strict";
import { normalizeConfig } from "../src/lib/config.mjs";
import { buildMomentumFilters, hasActiveMomentumFilters } from "../src/lib/futgg-client.mjs";

test("normalizeConfig keeps momentum filter arrays and clamps numeric ranges", () => {
  const config = normalizeConfig({
    minOverall: 91,
    maxOverall: 85,
    minPrice: 40_000,
    maxPrice: 35_000,
    listSize: 8,
    fallbackPricingLimit: 12,
    filterPositions: "ST, LM, ST",
    filterRarities: ["FUT Birthday", "UT Heroes", "FUT Birthday"],
  });

  assert.equal(config.minOverall, 91);
  assert.equal(config.maxOverall, 91);
  assert.equal(config.minPrice, 40_000);
  assert.equal(config.maxPrice, 40_000);
  assert.equal(config.fallbackPricingLimit, 8);
  assert.deepEqual(config.filterPositions, ["ST", "LM"]);
  assert.deepEqual(config.filterRarities, ["FUT Birthday", "UT Heroes"]);
});

test("normalizeConfig caps concurrency to a sane page budget", () => {
  const config = normalizeConfig({
    listSize: 24,
    fallbackPricingLimit: 24,
    concurrency: 50,
  });

  assert.equal(config.concurrency, 12);
});

test("momentum filter helpers detect active filters", () => {
  const defaults = buildMomentumFilters({});
  const filtered = buildMomentumFilters({
    minOverall: 88,
    filterPositions: ["CAM"],
    filterRarities: "FUT Birthday",
    onlyPrimaryPositions: true,
  });

  assert.equal(hasActiveMomentumFilters(defaults), false);
  assert.equal(hasActiveMomentumFilters(filtered), true);
  assert.deepEqual(filtered.positions, ["CAM"]);
  assert.deepEqual(filtered.rarities, ["FUT Birthday"]);
});
