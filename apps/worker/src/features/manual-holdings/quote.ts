const QUOTE_TIMEOUT_MS = 10_000;
// Yahoo 對沒有瀏覽器 User-Agent 的請求回 429（Edge: Too Many Requests）。
// Cloudflare Workers 的 fetch 預設不帶這個標頭。
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const YAHOO_CHART = "https://query1.finance.yahoo.com/v8/finance/chart/";
const CNBC_QUOTE =
  "https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol";
const NASDAQ_QUOTE = "https://api.nasdaq.com/api/quote/";
const STOOQ_QUOTE = "https://stooq.com/q/l/";

export type UsStockQuote = {
  price: number;
  name?: string;
};

export type QuoteOutcome =
  { ok: true; quote: UsStockQuote } | { ok: false; error: string };

type SourceHit =
  { ok: true; quote: UsStockQuote } | { ok: false; detail: string };

/** Yahoo 的代號用連字號表示特別股，例如 BRK.B → BRK-B。 */
export function yahooSymbol(symbol: string) {
  return symbol.replaceAll(".", "-");
}

export function stooqSymbol(symbol: string) {
  return `${symbol.toLowerCase()}.us`;
}

function parseMoney(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0)
    return value;
  if (typeof value !== "string") return null;
  const parsed = Number(value.replace(/[$,]/g, "").trim());
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function parseYahooChart(
  payload: unknown,
  symbol: string,
): UsStockQuote | null {
  if (typeof payload !== "object" || payload === null || !("chart" in payload))
    return null;
  const chart = payload.chart;
  if (
    typeof chart !== "object" ||
    chart === null ||
    !("result" in chart) ||
    !Array.isArray(chart.result) ||
    chart.result.length === 0
  )
    return null;
  const row = chart.result[0];
  if (typeof row !== "object" || row === null || !("meta" in row)) return null;
  const meta = row.meta;
  if (typeof meta !== "object" || meta === null) return null;
  const record = meta as Record<string, unknown>;
  const price = record.regularMarketPrice;
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0)
    return null;
  if (record.currency !== undefined && record.currency !== "USD") return null;
  const quoted = record.symbol;
  const expected = new Set([
    symbol.toUpperCase(),
    yahooSymbol(symbol).toUpperCase(),
  ]);
  if (typeof quoted === "string" && !expected.has(quoted.toUpperCase()))
    return null;
  const name =
    typeof record.shortName === "string"
      ? record.shortName
      : typeof record.longName === "string"
        ? record.longName
        : undefined;
  return name ? { price, name } : { price };
}

export function parseCnbcQuote(
  payload: unknown,
  symbol: string,
): UsStockQuote | null {
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("FormattedQuoteResult" in payload)
  )
    return null;
  const result = payload.FormattedQuoteResult;
  if (
    typeof result !== "object" ||
    result === null ||
    !("FormattedQuote" in result) ||
    !Array.isArray(result.FormattedQuote)
  )
    return null;
  const row = result.FormattedQuote.find(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      "symbol" in item &&
      String(item.symbol).toUpperCase() === symbol.toUpperCase(),
  );
  if (typeof row !== "object" || row === null) return null;
  const record = row as Record<string, unknown>;
  const price = parseMoney(record.last);
  if (price == null) return null;
  const name = typeof record.name === "string" ? record.name : undefined;
  return name ? { price, name } : { price };
}

export function parseNasdaqQuote(
  payload: unknown,
  symbol: string,
): UsStockQuote | null {
  if (typeof payload !== "object" || payload === null || !("data" in payload))
    return null;
  const data = payload.data;
  if (typeof data !== "object" || data === null) return null;
  const record = data as Record<string, unknown>;
  if (
    typeof record.symbol === "string" &&
    record.symbol.toUpperCase() !== symbol.toUpperCase()
  )
    return null;
  const primary = record.primaryData;
  if (typeof primary !== "object" || primary === null) return null;
  const price = parseMoney((primary as Record<string, unknown>).lastSalePrice);
  if (price == null) return null;
  const name =
    typeof record.companyName === "string" ? record.companyName : undefined;
  return name ? { price, name } : { price };
}

export function parseStooqCsv(text: string): UsStockQuote | null {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) return null;
  const header = lines[0]!.split(",").map((cell) => cell.trim().toLowerCase());
  const closeIndex = header.indexOf("close");
  if (closeIndex < 0) return null;
  const close = Number(lines[1]!.split(",")[closeIndex]?.trim());
  if (!Number.isFinite(close) || close <= 0) return null;
  return { price: close };
}

function snippet(body: string) {
  const flat = body.replace(/\s+/g, " ").trim();
  if (!flat || flat.startsWith("<")) return "";
  const text = flat.length > 80 ? `${flat.slice(0, 80)}…` : flat;
  return `（${text}）`;
}

async function readQuote(
  label: string,
  fetcher: typeof fetch,
  url: string,
  parse: (body: string) => UsStockQuote | null,
  headers: HeadersInit = {},
): Promise<SourceHit> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), QUOTE_TIMEOUT_MS);
  try {
    const requestHeaders = new Headers(headers);
    requestHeaders.set("Accept", "application/json, text/csv, text/plain");
    requestHeaders.set("User-Agent", BROWSER_USER_AGENT);
    const response = await fetcher(url, {
      headers: requestHeaders,
      signal: controller.signal,
    });
    const body = await response.text();
    if (!response.ok)
      return {
        ok: false,
        detail: `${label} HTTP ${response.status}${snippet(body)}`,
      };
    let quote: UsStockQuote | null;
    try {
      quote = parse(body);
    } catch {
      quote = null;
    }
    if (!quote) return { ok: false, detail: `${label} 回應沒有美元報價` };
    return { ok: true, quote };
  } catch (error) {
    const aborted = error instanceof Error && error.name === "AbortError";
    return {
      ok: false,
      detail: aborted ? `${label} 逾時` : `${label} 連線失敗`,
    };
  } finally {
    clearTimeout(timeout);
  }
}

function fetchYahoo(symbol: string, fetcher: typeof fetch) {
  const url = `${YAHOO_CHART}${encodeURIComponent(yahooSymbol(symbol))}?range=5d&interval=1d`;
  return readQuote("Yahoo Finance", fetcher, url, (body) =>
    parseYahooChart(JSON.parse(body) as unknown, symbol),
  );
}

function fetchCnbc(symbol: string, fetcher: typeof fetch) {
  const url = `${CNBC_QUOTE}?symbols=${encodeURIComponent(symbol)}&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json`;
  return readQuote("CNBC", fetcher, url, (body) =>
    parseCnbcQuote(JSON.parse(body) as unknown, symbol),
  );
}

function fetchNasdaq(symbol: string, fetcher: typeof fetch) {
  const url = `${NASDAQ_QUOTE}${encodeURIComponent(symbol)}/info?assetclass=stocks`;
  return readQuote(
    "Nasdaq",
    fetcher,
    url,
    (body) => parseNasdaqQuote(JSON.parse(body) as unknown, symbol),
    { Referer: "https://www.nasdaq.com/" },
  );
}

function fetchStooq(symbol: string, fetcher: typeof fetch) {
  const url = `${STOOQ_QUOTE}?s=${encodeURIComponent(stooqSymbol(symbol))}&f=sd2t2ohlcv&h&e=csv`;
  return readQuote("Stooq", fetcher, url, parseStooqCsv);
}

function fetchTemplate(
  template: string,
  symbol: string,
  fetcher: typeof fetch,
) {
  const url = template.replaceAll("{symbol}", encodeURIComponent(symbol));
  return readQuote("自訂報價來源", fetcher, url, (body) => {
    const trimmed = body.trim();
    const asNumber = Number(trimmed);
    if (Number.isFinite(asNumber) && asNumber > 0) return { price: asNumber };
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      return (
        parseYahooChart(parsed, symbol) ??
        parseCnbcQuote(parsed, symbol) ??
        parseNasdaqQuote(parsed, symbol)
      );
    } catch {
      return parseStooqCsv(trimmed);
    }
  });
}

function failure(details: string[]): QuoteOutcome {
  return { ok: false, error: `報價來源失敗：${details.join("；")}` };
}

/**
 * 取得一檔美股的美元報價。預設先問 Yahoo Finance（帶瀏覽器 User-Agent），
 * 失敗再問 CNBC 與 Nasdaq。Stooq 的舊 CSV 網址目前回 404，只在明確指定時使用。
 * `STOCK_QUOTE_SOURCE` 可設為 `yahoo`、`cnbc`、`nasdaq`、`stooq`，或含 `{symbol}` 的網址。
 */
export async function quoteUsStock(
  symbol: string,
  fetcher: typeof fetch = fetch,
  source?: string,
): Promise<QuoteOutcome> {
  const configured = source?.trim();
  const sources: Array<() => Promise<SourceHit>> = [];
  if (configured?.includes("{symbol}"))
    sources.push(() => fetchTemplate(configured, symbol, fetcher));
  else if (configured === "cnbc")
    sources.push(() => fetchCnbc(symbol, fetcher));
  else if (configured === "nasdaq")
    sources.push(() => fetchNasdaq(symbol, fetcher));
  else if (configured === "stooq")
    sources.push(() => fetchStooq(symbol, fetcher));
  else if (configured === "yahoo")
    sources.push(() => fetchYahoo(symbol, fetcher));
  else
    sources.push(
      () => fetchYahoo(symbol, fetcher),
      () => fetchCnbc(symbol, fetcher),
      () => fetchNasdaq(symbol, fetcher),
    );

  const details: string[] = [];
  for (const load of sources) {
    const hit = await load();
    if (hit.ok) return { ok: true, quote: hit.quote };
    details.push(hit.detail);
  }
  return failure(details);
}
