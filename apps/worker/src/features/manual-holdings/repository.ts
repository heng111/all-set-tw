import { and, asc, desc, eq, sql } from "drizzle-orm";
import {
  MANUAL_US_HOLDING_SOURCE,
  taipeiDateKey,
  type ManualHolding,
  type ManualHoldingCostCurrency,
  type ManualHoldingMarket,
} from "@taiwan-fin-hub/shared";
import {
  createDrizzle,
  exchangeRates,
  investmentPositions,
  manualHoldings,
  netWorthHistory,
} from "../../db";

export type ManualHoldingRecord = {
  id: string;
  market: string;
  symbol: string;
  name: string | null;
  accountLabel: string;
  shares: number;
  avgCost: number;
  costCurrency: string;
  lastPrice: number | null;
  pricedAt: string | null;
  quoteError: string | null;
  createdAt: string;
  updatedAt: string;
};

const holdingColumns = {
  id: manualHoldings.id,
  market: manualHoldings.market,
  symbol: manualHoldings.symbol,
  name: manualHoldings.name,
  accountLabel: manualHoldings.accountLabel,
  shares: manualHoldings.shares,
  avgCost: manualHoldings.avgCost,
  costCurrency: manualHoldings.costCurrency,
  lastPrice: manualHoldings.lastPrice,
  pricedAt: manualHoldings.pricedAt,
  quoteError: manualHoldings.quoteError,
  createdAt: manualHoldings.createdAt,
  updatedAt: manualHoldings.updatedAt,
};

export function toManualHolding(row: ManualHoldingRecord): ManualHolding {
  return {
    id: row.id,
    market: row.market as ManualHoldingMarket,
    symbol: row.symbol,
    name: row.name,
    accountLabel: row.accountLabel,
    shares: row.shares,
    avgCost: row.avgCost,
    costCurrency: row.costCurrency as ManualHoldingCostCurrency,
    currency: "USD",
    lastPrice: row.lastPrice,
    quoteError: row.quoteError,
    marketValue: row.lastPrice == null ? null : row.shares * row.lastPrice,
    pricedAt: row.pricedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listManualHoldingRecords(db: D1Database) {
  return createDrizzle(db)
    .select(holdingColumns)
    .from(manualHoldings)
    .orderBy(asc(manualHoldings.symbol), asc(manualHoldings.accountLabel))
    .all();
}

export async function findManualHolding(db: D1Database, id: string) {
  return createDrizzle(db)
    .select(holdingColumns)
    .from(manualHoldings)
    .where(eq(manualHoldings.id, id))
    .get();
}

export async function findManualHoldingByIdentity(
  db: D1Database,
  market: string,
  symbol: string,
  accountLabel: string,
) {
  return createDrizzle(db)
    .select(holdingColumns)
    .from(manualHoldings)
    .where(
      and(
        eq(manualHoldings.market, market),
        eq(manualHoldings.symbol, symbol),
        eq(manualHoldings.accountLabel, accountLabel),
      ),
    )
    .get();
}

export async function insertManualHolding(
  db: D1Database,
  row: ManualHoldingRecord,
) {
  await createDrizzle(db).insert(manualHoldings).values(row);
}

export async function updateManualHolding(
  db: D1Database,
  id: string,
  row: Partial<ManualHoldingRecord> & { updatedAt: string },
) {
  await createDrizzle(db)
    .update(manualHoldings)
    .set(row)
    .where(eq(manualHoldings.id, id));
}

export async function deleteManualHolding(db: D1Database, id: string) {
  await createDrizzle(db)
    .delete(manualHoldings)
    .where(eq(manualHoldings.id, id));
}

/**
 * 把目前的手動美股寫成同一天的完整持倉快照，並在能換算台幣時更新當天的股票走勢。
 * 不寫 `cost_basis`：有成本的 connector 會被當成直接券商，缺成本的列會讓整條股票成本線消失。
 */
export async function projectManualHoldingSnapshot(
  db: D1Database,
  holdings: ManualHoldingRecord[],
  asOfDate: string,
  now: string,
  usdToTwd: number | null,
) {
  const database = createDrizzle(db);
  const clearToday = database
    .delete(investmentPositions)
    .where(
      and(
        eq(investmentPositions.connectorId, MANUAL_US_HOLDING_SOURCE),
        eq(investmentPositions.asOfDate, asOfDate),
      ),
    );
  const clearAll = database
    .delete(investmentPositions)
    .where(eq(investmentPositions.connectorId, MANUAL_US_HOLDING_SOURCE));
  const inserts = holdings.map((holding) =>
    database.insert(investmentPositions).values({
      id: `${MANUAL_US_HOLDING_SOURCE}:${holding.id}:${asOfDate}`,
      connectorId: MANUAL_US_HOLDING_SOURCE,
      sourceId: holding.id,
      assetType: "stock",
      symbol: holding.symbol,
      name: holding.name ?? holding.symbol,
      brokerNo: null,
      brokerAccount: null,
      market: "US",
      quantity: holding.shares,
      marketValue:
        holding.lastPrice == null ? null : holding.shares * holding.lastPrice,
      cashBalance: null,
      costBasis: null,
      unrealizedPnl: null,
      currency: "USD",
      asOfDate,
      rawPayload: JSON.stringify({
        accountLabel: holding.accountLabel,
        avgCost: holding.avgCost,
        costCurrency: holding.costCurrency,
        lastPrice: holding.lastPrice,
      }),
      createdAt: now,
      updatedAt: now,
    }),
  );

  let twd = 0;
  let valuedCount = 0;
  if (usdToTwd != null) {
    for (const holding of holdings) {
      if (holding.lastPrice == null) continue;
      valuedCount += 1;
      twd += holding.shares * holding.lastPrice * usdToTwd;
    }
  }
  const priorHistory = await database
    .select({ id: netWorthHistory.id })
    .from(netWorthHistory)
    .where(
      and(
        eq(netWorthHistory.source, MANUAL_US_HOLDING_SOURCE),
        eq(netWorthHistory.assetType, "stock"),
      ),
    )
    .limit(1)
    .get();
  const writeHistory =
    valuedCount > 0 || (holdings.length === 0 && priorHistory);
  const history = writeHistory
    ? database
        .insert(netWorthHistory)
        .values({
          id: `${MANUAL_US_HOLDING_SOURCE}:stock:${asOfDate}`,
          date: asOfDate,
          netWorth: Math.round(twd),
          assetType: "stock",
          source: MANUAL_US_HOLDING_SOURCE,
          snapshottedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            netWorthHistory.source,
            netWorthHistory.assetType,
            netWorthHistory.date,
          ],
          set: { netWorth: Math.round(twd), snapshottedAt: now },
        })
    : null;

  const [first, ...rest] = [
    holdings.length === 0 ? clearAll : clearToday,
    ...inserts,
    ...(history ? [history] : []),
  ];
  if (first) await database.batch([first, ...rest]);
}

/** 目前手動美股的台幣成本，供股票成本線從第一次計入市值那天起加上這筆成本。 */
export async function loadManualUsCostAdjustment(db: D1Database) {
  const database = createDrizzle(db);
  const latest = await database
    .select({
      date: netWorthHistory.date,
      netWorth: netWorthHistory.netWorth,
    })
    .from(netWorthHistory)
    .where(
      and(
        eq(netWorthHistory.source, MANUAL_US_HOLDING_SOURCE),
        eq(netWorthHistory.assetType, "stock"),
      ),
    )
    .orderBy(desc(netWorthHistory.date))
    .limit(1)
    .get();
  if (!latest || latest.netWorth <= 0) return null;

  const start = await database
    .select({
      date: sql<string>`min(${netWorthHistory.date})`.as("date"),
    })
    .from(netWorthHistory)
    .where(
      and(
        eq(netWorthHistory.source, MANUAL_US_HOLDING_SOURCE),
        eq(netWorthHistory.assetType, "stock"),
        sql`${netWorthHistory.netWorth} > 0`,
      ),
    )
    .get();
  if (!start?.date) return null;

  const [holdings, usd] = await Promise.all([
    listManualHoldingRecords(db),
    database
      .select({ rateToTwd: exchangeRates.rateToTwd })
      .from(exchangeRates)
      .where(eq(exchangeRates.currency, "USD"))
      .get(),
  ]);
  if (
    holdings.some((holding) => holding.costCurrency === "USD") &&
    (usd?.rateToTwd == null || usd.rateToTwd <= 0)
  )
    return null;

  const costTwd = holdings.reduce((sum, holding) => {
    const cost = holding.shares * holding.avgCost;
    if (holding.costCurrency === "TWD") return sum + cost;
    return sum + cost * (usd?.rateToTwd ?? 0);
  }, 0);
  return { startDate: start.date, costTwd };
}

export function holdingPriceIsStale(
  holding: Pick<ManualHoldingRecord, "lastPrice" | "pricedAt">,
  now: Date,
) {
  if (holding.lastPrice == null || !holding.pricedAt) return true;
  const priced = new Date(holding.pricedAt);
  if (Number.isNaN(priced.getTime())) return true;
  return taipeiDateKey(priced) < taipeiDateKey(now);
}
