import {
  MANUAL_US_HOLDING_SOURCE,
  taipeiDateKey,
  type ManualHolding,
  type ManualHoldingInput,
} from "@taiwan-fin-hub/shared";
import { listExchangeRates } from "../exchange-rates/repository";
import { ensureUsdExchangeRate } from "../exchange-rates/service";
import { quoteUsStock } from "./quote";
import {
  deleteManualHolding,
  findManualHolding,
  findManualHoldingByIdentity,
  holdingPriceIsStale,
  insertManualHolding,
  listManualHoldingRecords,
  projectManualHoldingSnapshot,
  toManualHolding,
  updateManualHolding,
  type ManualHoldingRecord,
} from "./repository";

export class ManualHoldingNotFoundError extends Error {
  constructor() {
    super("找不到這筆手動持股。");
    this.name = "ManualHoldingNotFoundError";
  }
}

export class DuplicateManualHoldingError extends Error {
  constructor() {
    super("同一個帳戶已經有這檔美股。");
    this.name = "DuplicateManualHoldingError";
  }
}

type QuoteOptions = {
  fetcher?: typeof fetch;
  quoteSource?: string;
  now?: Date;
};

async function usdRateToTwd(db: D1Database) {
  const usd = (await listExchangeRates(db)).find(
    (rate) => rate.currency === "USD",
  );
  return usd && usd.rateTwd > 0 ? usd.rateTwd : null;
}

async function projectHoldings(db: D1Database, now: Date) {
  const holdings = await listManualHoldingRecords(db);
  await projectManualHoldingSnapshot(
    db,
    holdings,
    taipeiDateKey(now),
    now.toISOString(),
    await usdRateToTwd(db),
  );
}

async function quoteHolding(
  db: D1Database,
  holding: ManualHoldingRecord,
  options: QuoteOptions,
) {
  const result = await quoteUsStock(
    holding.symbol,
    options.fetcher,
    options.quoteSource,
  );
  const now = (options.now ?? new Date()).toISOString();
  if (!result.ok) {
    await updateManualHolding(db, holding.id, {
      quoteError: result.error,
      updatedAt: now,
    });
    return { ...holding, quoteError: result.error, updatedAt: now };
  }
  await updateManualHolding(db, holding.id, {
    lastPrice: result.quote.price,
    pricedAt: now,
    quoteError: null,
    ...(result.quote.name ? { name: result.quote.name } : {}),
    updatedAt: now,
  });
  return {
    ...holding,
    lastPrice: result.quote.price,
    pricedAt: now,
    quoteError: null,
    name: result.quote.name ?? holding.name,
    updatedAt: now,
  };
}

export async function getManualHoldings(db: D1Database) {
  return (await listManualHoldingRecords(db)).map(toManualHolding);
}

export async function addManualHolding(
  db: D1Database,
  input: ManualHoldingInput,
  options: QuoteOptions = {},
) {
  const existing = await findManualHoldingByIdentity(
    db,
    input.market,
    input.symbol,
    input.accountLabel,
  );
  if (existing) throw new DuplicateManualHoldingError();

  const now = options.now ?? new Date();
  const stamp = now.toISOString();
  const id = `${MANUAL_US_HOLDING_SOURCE}:${crypto.randomUUID()}`;
  const row: ManualHoldingRecord = {
    id,
    market: input.market,
    symbol: input.symbol,
    name: null,
    accountLabel: input.accountLabel,
    shares: input.shares,
    avgCost: input.avgCost,
    costCurrency: input.costCurrency,
    lastPrice: null,
    pricedAt: null,
    quoteError: null,
    createdAt: stamp,
    updatedAt: stamp,
  };
  await insertManualHolding(db, row);
  await ensureUsdExchangeRate(db, options.fetcher);
  await quoteHolding(db, row, { ...options, now });
  await projectHoldings(db, now);
  return id;
}

export async function editManualHolding(
  db: D1Database,
  id: string,
  input: Partial<ManualHoldingInput>,
  options: QuoteOptions = {},
) {
  const current = await findManualHolding(db, id);
  if (!current) throw new ManualHoldingNotFoundError();

  const next = {
    market: input.market ?? current.market,
    symbol: input.symbol ?? current.symbol,
    accountLabel: input.accountLabel ?? current.accountLabel,
    shares: input.shares ?? current.shares,
    avgCost: input.avgCost ?? current.avgCost,
    costCurrency: input.costCurrency ?? current.costCurrency,
  };
  const clash = await findManualHoldingByIdentity(
    db,
    next.market,
    next.symbol,
    next.accountLabel,
  );
  if (clash && clash.id !== id) throw new DuplicateManualHoldingError();

  const now = options.now ?? new Date();
  const symbolChanged = next.symbol !== current.symbol;
  await updateManualHolding(db, id, {
    ...next,
    ...(symbolChanged
      ? { lastPrice: null, pricedAt: null, name: null, quoteError: null }
      : {}),
    updatedAt: now.toISOString(),
  });
  const saved = await findManualHolding(db, id);
  if (!saved) throw new ManualHoldingNotFoundError();
  await ensureUsdExchangeRate(db, options.fetcher);
  if (symbolChanged || holdingPriceIsStale(saved, now))
    await quoteHolding(db, saved, { ...options, now });
  await projectHoldings(db, now);
}

export async function removeManualHolding(
  db: D1Database,
  id: string,
  options: QuoteOptions = {},
) {
  const current = await findManualHolding(db, id);
  if (!current) throw new ManualHoldingNotFoundError();
  await deleteManualHolding(db, id);
  await projectHoldings(db, options.now ?? new Date());
}

/**
 * 台北日尚未報價的持股才向報價來源要價格；`force` 則全部重抓。
 * 沒有持股時清掉今天的快照，讓淨資產不再沿用已刪除的市值。
 */
export async function refreshDueManualHoldings(
  db: D1Database,
  options: QuoteOptions & { force?: boolean } = {},
) {
  const now = options.now ?? new Date();
  await ensureUsdExchangeRate(db, options.fetcher);
  const holdings = await listManualHoldingRecords(db);
  const pending = options.force
    ? holdings
    : holdings.filter((holding) => holdingPriceIsStale(holding, now));
  const quotes = new Map<string, Awaited<ReturnType<typeof quoteUsStock>>>();
  for (const holding of pending) {
    if (quotes.has(holding.symbol)) continue;
    quotes.set(
      holding.symbol,
      await quoteUsStock(holding.symbol, options.fetcher, options.quoteSource),
    );
  }
  for (const holding of pending) {
    const result = quotes.get(holding.symbol);
    if (!result) continue;
    if (!result.ok) {
      await updateManualHolding(db, holding.id, {
        quoteError: result.error,
        updatedAt: now.toISOString(),
      });
      continue;
    }
    await updateManualHolding(db, holding.id, {
      lastPrice: result.quote.price,
      pricedAt: now.toISOString(),
      quoteError: null,
      ...(result.quote.name ? { name: result.quote.name } : {}),
      updatedAt: now.toISOString(),
    });
  }
  await projectHoldings(db, now);
  return getManualHoldings(db);
}

export type { ManualHolding };
