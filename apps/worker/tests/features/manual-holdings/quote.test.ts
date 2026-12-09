import { describe, expect, it } from "vitest";
import {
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

  it("Yahoo 失敗時改用 Stooq；指定 yahoo 時不改試其他來源", async () => {
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("finance.yahoo.com"))
        return new Response("no", { status: 502 });
      if (url.includes("stooq.com"))
        return new Response(
          "Symbol,Date,Time,Open,High,Low,Close,Volume\nAAPL.US,2026-12-08,22:00:00,1,2,3,180,10\n",
        );
      return new Response("no", { status: 404 });
    };

    await expect(quoteUsStock("AAPL", fetcher)).resolves.toEqual({
      price: 180,
    });
    await expect(quoteUsStock("AAPL", fetcher, "yahoo")).resolves.toBeNull();
  });
});
