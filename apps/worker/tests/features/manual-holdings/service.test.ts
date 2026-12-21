import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { taipeiDateKey } from "@taiwan-fin-hub/shared";
import { createTestD1 } from "../../helpers/d1";
import {
  createDrizzle,
  investmentPositions,
  netWorthHistory,
} from "../../../src/db";
import {
  addManualHolding,
  DuplicateManualHoldingError,
  editManualHolding,
  getManualHoldings,
  refreshDueManualHoldings,
  removeManualHolding,
} from "../../../src/features/manual-holdings/service";
import { getNetWorthChartHistory } from "../../../src/features/net-worth/service";

const now = new Date("2026-12-09T01:00:00.000Z");
const asOfDate = taipeiDateKey(now);

function marketFetcher(prices: Record<string, number>): typeof fetch {
  return async (input) => {
    const url = String(input);
    if (url.includes("open.er-api.com")) {
      return Response.json({
        result: "success",
        base_code: "TWD",
        time_last_update_unix: now.getTime() / 1000,
        rates: { TWD: 1, USD: 1 / 32, JPY: 5, EUR: 1 / 36 },
      });
    }
    const symbol = decodeURIComponent(
      url.split("/chart/")[1]?.split("?")[0] ?? "",
    );
    const price = prices[symbol];
    if (price == null) return new Response("no", { status: 404 });
    return Response.json({
      chart: {
        result: [
          {
            meta: {
              currency: "USD",
              symbol,
              regularMarketPrice: price,
              shortName: `${symbol} Inc`,
            },
          },
        ],
      },
    });
  };
}

describe("手動美股市值與淨資產（隔離 D1）", () => {
  let harness: Awaited<ReturnType<typeof createTestD1>>;
  beforeAll(async () => {
    harness = await createTestD1();
  }, 60_000);
  afterAll(async () => {
    await harness?.mf.dispose();
  });
  beforeEach(async () => {
    await harness.binding.batch([
      harness.binding.prepare("DELETE FROM manual_holdings"),
      harness.binding.prepare("DELETE FROM investment_positions"),
      harness.binding.prepare("DELETE FROM net_worth_history"),
      harness.binding.prepare("DELETE FROM exchange_rates"),
    ]);
  });

  async function positions() {
    return createDrizzle(harness.binding)
      .select()
      .from(investmentPositions)
      .all();
  }

  async function stockHistory() {
    return createDrizzle(harness.binding)
      .select()
      .from(netWorthHistory)
      .where(eq(netWorthHistory.source, "manual-us"))
      .all();
  }

  it("同一代號的兩個帳戶分別計入美元市值，並以 USD/TWD 寫入股票走勢", async () => {
    const fetcher = marketFetcher({ AAPL: 250 });
    await addManualHolding(
      harness.binding,
      {
        market: "US",
        symbol: "AAPL",
        accountLabel: "外幣交割",
        shares: 4,
        avgCost: 100,
        costCurrency: "USD",
      },
      { fetcher, now, quoteSource: "yahoo" },
    );
    await addManualHolding(
      harness.binding,
      {
        market: "US",
        symbol: "AAPL",
        accountLabel: "台幣交割",
        shares: 1,
        avgCost: 3_200,
        costCurrency: "TWD",
      },
      { fetcher, now, quoteSource: "yahoo" },
    );

    const rows = await positions();
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.costBasis == null)).toBe(true);
    expect(
      rows.every((row) => row.currency === "USD" && row.market === "US"),
    ).toBe(true);
    expect(
      rows.map((row) => row.marketValue).sort((a, b) => (a ?? 0) - (b ?? 0)),
    ).toEqual([250, 1000]);

    const history = await stockHistory();
    // (4 + 1) * 250 USD * 32 = 40,000 TWD。成本不寫進 investment_positions。
    expect(history).toEqual([
      expect.objectContaining({
        date: asOfDate,
        assetType: "stock",
        netWorth: 40_000,
      }),
    ]);

    await expect(
      addManualHolding(
        harness.binding,
        {
          market: "US",
          symbol: "AAPL",
          accountLabel: "外幣交割",
          shares: 1,
          avgCost: 1,
          costCurrency: "USD",
        },
        { fetcher, now, quoteSource: "yahoo" },
      ),
    ).rejects.toBeInstanceOf(DuplicateManualHoldingError);
  });

  it("修改股數後重算市值；刪除最後一筆時走勢改記 0，且不把成本算進券商成本線的缺漏", async () => {
    const database = createDrizzle(harness.binding);
    await database.insert(investmentPositions).values({
      id: "broker",
      connectorId: "sinotrade",
      sourceId: "broker",
      assetType: "stock",
      name: "台股",
      brokerNo: "9A00",
      brokerAccount: "A",
      market: "TW",
      marketValue: 100_000,
      costBasis: 80_000,
      currency: "TWD",
      asOfDate,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    const fetcher = marketFetcher({ AAPL: 250 });
    const id = await addManualHolding(
      harness.binding,
      {
        market: "US",
        symbol: "AAPL",
        accountLabel: "外幣交割",
        shares: 4,
        avgCost: 100,
        costCurrency: "USD",
      },
      { fetcher, now, quoteSource: "yahoo" },
    );
    await editManualHolding(
      harness.binding,
      id,
      { shares: 2 },
      { fetcher, now, quoteSource: "yahoo" },
    );

    const edited = (await positions()).find(
      (row) => row.connectorId === "manual-us",
    );
    expect(edited).toMatchObject({
      quantity: 2,
      marketValue: 500,
      costBasis: null,
    });
    expect((await stockHistory())[0]).toMatchObject({ netWorth: 16_000 });

    const chart = await getNetWorthChartHistory(harness.binding);
    const costOnDay = chart.find(
      (row) => row.assetType === "stock_cost" && row.date === asOfDate,
    );
    // 4 股改成 2 股後，成本是 200 USD * 32 = 6,400，加在當天的券商成本上。
    expect(costOnDay?.netWorth).toBe(80_000 + 6_400);

    await removeManualHolding(harness.binding, id, { now });
    expect(
      (await positions()).filter((row) => row.connectorId === "manual-us"),
    ).toEqual([]);
    expect((await stockHistory())[0]).toMatchObject({ netWorth: 0 });
    const afterDelete = await getNetWorthChartHistory(harness.binding);
    expect(
      afterDelete.find(
        (row) => row.assetType === "stock_cost" && row.date === asOfDate,
      )?.netWorth,
    ).toBe(80_000);
  });

  it("Yahoo 拒絕時改用 Nasdaq 報價；全部失敗則留下原因而不是空白報價", async () => {
    const yahooBlocked: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("open.er-api.com")) {
        return Response.json({
          result: "success",
          base_code: "TWD",
          time_last_update_unix: now.getTime() / 1000,
          rates: { TWD: 1, USD: 1 / 32, JPY: 5, EUR: 1 / 36 },
        });
      }
      if (url.includes("finance.yahoo.com"))
        return new Response("Edge: Too Many Requests", { status: 429 });
      if (url.includes("quote.cnbc.com"))
        return new Response("Access Denied", { status: 403 });
      if (url.includes("api.nasdaq.com"))
        return Response.json({
          data: {
            symbol: "TTWO",
            companyName: "Take-Two Interactive",
            primaryData: { lastSalePrice: "$235.57" },
          },
        });
      return new Response("missing", { status: 404 });
    };
    await addManualHolding(
      harness.binding,
      {
        market: "US",
        symbol: "TTWO",
        accountLabel: "測試帳戶",
        shares: 4,
        avgCost: 200,
        costCurrency: "USD",
      },
      { fetcher: yahooBlocked, now, quoteSource: undefined },
    );
    const priced = await getManualHoldings(harness.binding);
    expect(priced[0]).toMatchObject({
      symbol: "TTWO",
      lastPrice: 235.57,
      quoteError: null,
      marketValue: 4 * 235.57,
    });

    const allDown: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("open.er-api.com")) return yahooBlocked(input);
      return new Response("Edge: Too Many Requests", { status: 429 });
    };
    const refreshed = await refreshDueManualHoldings(harness.binding, {
      fetcher: allDown,
      now,
      force: true,
    });
    expect(refreshed[0]?.lastPrice).toBe(235.57);
    expect(refreshed[0]?.quoteError).toContain("報價來源失敗");
    expect(refreshed[0]?.quoteError).toContain("HTTP 429");
  });
});
