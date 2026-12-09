import { describe, expect, it } from "vitest";
import {
  parseCnbcQuote,
  parseNasdaqQuote,
  parseStooqCsv,
  parseYahooChart,
  quoteUsStock,
} from "../../../src/features/manual-holdings/quote";

describe("美股報價解析", () => {
  it("接受美元 Yahoo 報價並拒絕非美元或代號不符", () => {
    expect(
      parseYahooChart(
        {
          chart: {
            result: [
              {
                meta: {
                  currency: "USD",
                  symbol: "AAPL",
                  regularMarketPrice: 250.5,
                  shortName: "Apple",
                },
              },
            ],
          },
        },
        "AAPL",
      ),
    ).toEqual({ price: 250.5, name: "Apple" });

    expect(
      parseYahooChart(
        {
          chart: {
            result: [
              {
                meta: {
                  currency: "TWD",
                  symbol: "AAPL",
                  regularMarketPrice: 250.5,
                },
              },
            ],
          },
        },
        "AAPL",
      ),
    ).toBeNull();
    expect(
      parseYahooChart(
        {
          chart: {
            result: [
              {
                meta: {
                  currency: "USD",
                  symbol: "MSFT",
                  regularMarketPrice: 10,
                },
              },
            ],
          },
        },
        "AAPL",
      ),
    ).toBeNull();
  });

  it("從 Stooq CSV 讀取收盤價，略過沒有收盤的列", () => {
    expect(
      parseStooqCsv(
        "Symbol,Date,Time,Open,High,Low,Close,Volume\nAAPL.US,2026-12-08,22:00:00,1,2,3,250.5,10\n",
      ),
    ).toEqual({ price: 250.5 });
    expect(
      parseStooqCsv(
        "Symbol,Date,Time,Open,High,Low,Close,Volume\nAAPL.US,N/D,N/D,N/D,N/D,N/D,N/D,N/D\n",
      ),
    ).toBeNull();
  });

  it("解析 CNBC 與 Nasdaq 的美元報價", () => {
    expect(
      parseCnbcQuote(
        {
          FormattedQuoteResult: {
            FormattedQuote: [
              { symbol: "TTWO", last: "237.24", name: "Take-Two" },
            ],
          },
        },
        "TTWO",
      ),
    ).toEqual({ price: 237.24, name: "Take-Two" });
    expect(
      parseNasdaqQuote(
        {
          data: {
            symbol: "TTWO",
            companyName: "Take-Two Interactive",
            primaryData: { lastSalePrice: "$235.57" },
          },
        },
        "TTWO",
      ),
    ).toEqual({ price: 235.57, name: "Take-Two Interactive" });
  });

  it("Yahoo 回 429 時改用 CNBC，並帶上瀏覽器 User-Agent；指定 yahoo 時不改試", async () => {
    const agents: string[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      agents.push(headers.get("User-Agent") ?? "");
      if (url.includes("finance.yahoo.com"))
        return new Response("Edge: Too Many Requests", { status: 429 });
      if (url.includes("quote.cnbc.com"))
        return Response.json({
          FormattedQuoteResult: {
            FormattedQuote: [
              { symbol: "TTWO", last: "237.24", name: "Take-Two" },
            ],
          },
        });
      return new Response("missing", { status: 404 });
    };

    await expect(quoteUsStock("TTWO", fetcher)).resolves.toEqual({
      ok: true,
      quote: { price: 237.24, name: "Take-Two" },
    });
    expect(agents.every((agent) => agent.includes("Chrome"))).toBe(true);
    await expect(quoteUsStock("TTWO", fetcher, "yahoo")).resolves.toMatchObject(
      {
        ok: false,
        error: expect.stringContaining("Yahoo Finance HTTP 429"),
      },
    );
  });

  it("來源都失敗時回傳報價來源失敗與各來源原因", async () => {
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("finance.yahoo.com"))
        return new Response("Edge: Too Many Requests", { status: 429 });
      if (url.includes("quote.cnbc.com"))
        return new Response("Access Denied", { status: 403 });
      if (url.includes("api.nasdaq.com"))
        return new Response("no", { status: 503 });
      return new Response("missing", { status: 404 });
    };

    const result = await quoteUsStock("TTWO", fetcher);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("報價來源失敗");
    expect(result.error).toContain("Yahoo Finance HTTP 429");
    expect(result.error).toContain("CNBC HTTP 403");
    expect(result.error).toContain("Nasdaq HTTP 503");
  });
});
