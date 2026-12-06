// Tiny dependency-free property-test runner.
//
//   forAll(gen.int(0, 9), (n) => assert.ok(n < 10));
//
// Runs are deterministic. A failure prints the seed and the failing input; rerun
// just that input with PROP_SEED=<seed>. Raise coverage with PROP_RUNS=5000.
// Inputs grow with the run number, so the first failure is usually a small one.
const DEFAULT_RUNS = Number(process.env.PROP_RUNS) || 300;
const BASE_SEED = Number(process.env.PROP_SEED) || 0xc0ffee;

function mulberry32(seed) {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

// A generator is a function (random, size) -> value, where size goes 0..1.
export const gen = {
  int: (min, max) => (random) => Math.floor(random() * (max - min + 1)) + min,
  float: (min, max) => (random) => random() * (max - min) + min,
  bool: () => (random) => random() < 0.5,
  constant: (value) => () => value,
  pick: (values) => (random) => values[Math.floor(random() * values.length)],
  oneOf: (...generators) => (random, size) => generators[Math.floor(random() * generators.length)](random, size),
  array: (item, minLength = 0, maxLength = 12) => (random, size) => {
    const length = minLength + Math.floor(random() * (Math.ceil((maxLength - minLength) * size) + 1));
    return Array.from({ length }, () => item(random, size));
  },
  record: (shape) => (random, size) =>
    Object.fromEntries(Object.entries(shape).map(([key, generator]) => [key, generator(random, size)])),
  map: (generator, transform) => (random, size) => transform(generator(random, size)),
  // Values a careless caller, a bad config file or a changed API could hand us.
  junk: () => (random) => {
    const values = [undefined, null, "", " ", "abc", "12", "-7", "1e9", "NaN", 0, -1, 1.5, 1e12, -1e12, Number.NaN,
      Infinity, true, false, [], ["x", "x", " "], {}, { price: "x" }];
    return values[Math.floor(random() * values.length)];
  },
};

export function shuffled(values, random) {
  const copy = [...values];

  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    [copy[index], copy[swapIndex]] = [copy[swapIndex], copy[index]];
  }

  return copy;
}

export function forAll(generator, property, { runs = DEFAULT_RUNS } = {}) {
  for (let run = 0; run < runs; run += 1) {
    const seed = (BASE_SEED + run * 0x9e3779b1) >>> 0;
    const random = mulberry32(seed);
    const size = runs === 1 ? 1 : Math.min(1, (run + 1) / (runs * 0.6));
    const input = generator(random, size);

    try {
      property(input, random);
    } catch (error) {
      const shown = JSON.stringify(input, (key, value) => (value === undefined ? "__undefined__" : value), 1);
      error.message = `Property failed on run ${run} (seed ${seed}).\nInput: ${shown?.slice(0, 2_000)}\n${error.message}`;
      throw error;
    }
  }
}
