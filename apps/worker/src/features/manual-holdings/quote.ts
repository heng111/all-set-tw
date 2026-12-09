const QUOTE_TIMEOUT_MS = 10_000;
const YAHOO_CHART = "https://query1.finance.yahoo.com/v8/finance/chart/";
const STOOQ_QUOTE = "https://stooq.com/q/l/";

export type UsStockQuote = {
  price: number;
  name?: string;
};

/** Yahoo 的代號用連字號表示特別股，例如 BRK.B → BRK-B。 */
export function yahooSymbol(symbol: string) {
  return symbol.replaceAll(".", "-");
}

export function stooqSymbol(symbol: string) {
  return `${symbol.toLowerCase()}.us`;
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

async function readQuote(
  fetcher: typeof fetch,
  url: string,
  parse: (body: string) => UsStockQuote | null,
) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), QUOTE_TIMEOUT_MS);
  try {
    const response = await fetcher(url, {
      headers: { Accept: "application/json, text/csv, text/plain" },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return parse(await response.text());
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function fetchYahoo(symbol: string, fetcher: typeof fetch) {
  const url = `${YAHOO_CHART}${encodeURIComponent(yahooSymbol(symbol))}?range=5d&interval=1d`;
  return readQuote(fetcher, url, (body) => {
    try {
      return parseYahooChart(JSON.parse(body) as unknown, symbol);
    } catch {
      return null;
    }
  });
}

function fetchStooq(symbol: string, fetcher: typeof fetch) {
  const url = `${STOOQ_QUOTE}?s=${encodeURIComponent(stooqSymbol(symbol))}&f=sd2t2ohlcv&h&e=csv`;
  return readQuote(fetcher, url, parseStooqCsv);
}

function fetchTemplate(
  template: string,
  symbol: string,
  fetcher: typeof fetch,
) {
  const url = template.replaceAll("{symbol}", encodeURIComponent(symbol));
  return readQuote(fetcher, url, (body) => {
    const trimmed = body.trim();
    const asNumber = Number(trimmed);
    if (Number.isFinite(asNumber) && asNumber > 0) return { price: asNumber };
    try {
      const yahoo = parseYahooChart(JSON.parse(trimmed) as unknown, symbol);
      if (yahoo) return yahoo;
    } catch {
      // 不是 JSON 時改試 CSV。
    }
    return parseStooqCsv(trimmed);
  });
}

/**
 * 取得一檔美股的美元報價。預設先用免金鑰的 Yahoo Finance，失敗再試 Stooq。
 * `STOCK_QUOTE_SOURCE` 可設為 `yahoo`、`stooq`，或含 `{symbol}` 的網址範本。
 * 失敗時回傳 null，不丟出例外，讓其他持股照常更新。
 */
export async function quoteUsStock(
  symbol: string,
  fetcher: typeof fetch = fetch,
  source?: string,
): Promise<UsStockQuote | null> {
  const configured = source?.trim();
  if (configured?.includes("{symbol}"))
    return fetchTemplate(configured, symbol, fetcher);
  if (configured === "stooq") return fetchStooq(symbol, fetcher);
  const yahoo = await fetchYahoo(symbol, fetcher);
  if (yahoo || configured === "yahoo") return yahoo;
  return fetchStooq(symbol, fetcher);
}
