// HTTP plumbing for the local dashboard server.
const MAX_REQUEST_BODY_BYTES = 64 * 1_024;
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

export class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

// The dashboard is a control panel on the user's own machine. Any web page the
// user visits can try to reach http://127.0.0.1:<port>, so a request is only
// served when it is addressed to this machine by name (blocks DNS rebinding) and,
// if it changes anything, does not come from another site (blocks cross-site POSTs).
// Requests with no Origin header (the launcher, curl, the stop tool) are local.
export function isTrustedRequest({ method, host, origin }, boundHost = "127.0.0.1") {
  let hostname;

  try {
    hostname = new URL(`http://${host}`).hostname;
  } catch {
    return false;
  }

  // Binding to a non-loopback address is an explicit choice to serve the network,
  // so the name check only applies to the default loopback bind.
  if (LOOPBACK_HOSTNAMES.has(boundHost) && !LOOPBACK_HOSTNAMES.has(hostname)) {
    return false;
  }

  if (method === "GET" || method === "HEAD" || !origin) {
    return true;
  }

  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function readRequestJson(request) {
  const chunks = [];
  let size = 0;

  for await (const chunk of request) {
    size += chunk.length;

    if (size > MAX_REQUEST_BODY_BYTES) {
      throw new HttpError(413, "Request body is too large.");
    }

    chunks.push(chunk);
  }

  if (!chunks.length) {
    return {};
  }

  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return body && typeof body === "object" && !Array.isArray(body) ? body : {};
  } catch {
    throw new HttpError(400, "Request body is not valid JSON.");
  }
}

export function writeJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(`${JSON.stringify(payload)}\n`);
}

function compactCandidate(candidate, recentSalesLimit = 0) {
  const { recentSales = [], liveAuctions, comparableSales, comparableSales24h, ...rest } = candidate ?? {};

  return {
    ...rest,
    recentSales: (Array.isArray(recentSales) ? recentSales : []).slice(0, recentSalesLimit).map((sale) => ({
      timeSold: sale?.timeSold ?? null,
      soldDate: sale?.soldDate ?? null,
      price: sale?.price ?? null,
    })),
  };
}

// What the browser gets: the full state minus the bulky per-card market arrays.
export function buildClientState(state) {
  return {
    ...state,
    liveCandidates: (state.liveCandidates ?? []).map((candidate) => compactCandidate(candidate, 5)),
    rejectedCards: (state.rejectedCards ?? []).map((candidate) => compactCandidate(candidate)),
    scannedCards: (state.scannedCards ?? []).map((candidate) => compactCandidate(candidate)),
    recentAlerts: (state.recentAlerts ?? []).map((alert) => compactCandidate(alert)),
    alertHistory: (state.alertHistory ?? []).slice(0, 20).map((alert) => ({
      itemId: alert?.itemId ?? null,
      href: alert?.href ?? null,
      name: alert?.name ?? null,
      imageSrc: alert?.imageSrc ?? null,
      currentPrice: alert?.currentPrice ?? null,
      conservativeNetProfit: alert?.conservativeNetProfit ?? null,
      detectedAt: alert?.detectedAt ?? null,
      trackingStatus: alert?.trackingStatus ?? null,
    })),
  };
}
