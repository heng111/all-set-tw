import { z } from "zod";
import {
  assetExchangeRateCurrencies,
  DEFAULT_EXCHANGE_CURRENCIES,
  taipeiDateKey,
} from "@taiwan-fin-hub/shared";
import {
  listAssetCurrencyAmounts,
  listExchangeRates,
  upsertExchangeRates,
} from "./repository";

export const EXCHANGE_RATE_API_URL = "https://open.er-api.com/v6/latest/TWD";

const PROVIDER_TIMEOUT_MS = 10_000;

const providerResponseSchema = z.object({
  result: z.literal("success"),
  base_code: z.literal("TWD"),
  time_last_update_unix: z.number().int().positive(),
  rates: z.record(z.string(), z.number().finite()),
});

export class ExchangeRateProviderError extends Error {
  constructor(message = "Exchange rate provider is unavailable.") {
    super(message);
    this.name = "ExchangeRateProviderError";
  }
}

export function getExchangeRates(db: D1Database) {
  return listExchangeRates(db);
}

export async function getExchangeRateCurrencies(db: D1Database) {
  return assetExchangeRateCurrencies(await listAssetCurrencyAmounts(db));
}

export function exchangeRateRefreshDue(
  rates: ReadonlyArray<{
    currency: string;
    updatedAt: string;
    rateTwd?: number;
  }>,
  now: Date,
) {
  const usd = rates.find((rate) => rate.currency === "USD");
  if (!usd || (usd.rateTwd != null && usd.rateTwd <= 0)) return true;
  const updated = new Date(usd.updatedAt);
  if (Number.isNaN(updated.getTime())) return true;
  return taipeiDateKey(updated) < taipeiDateKey(now);
}

/** 還沒有 USD 匯率時才向來源抓取，讓外幣餘額在下一次讀取就能計入淨資產。 */
export async function ensureUsdExchangeRate(
  db: D1Database,
  fetcher: typeof fetch = fetch,
) {
  const current = await listExchangeRates(db);
  const usd = current.find((rate) => rate.currency === "USD");
  if (usd && usd.rateTwd > 0) return { rates: current, filled: false };
  try {
    return { rates: await refreshExchangeRates(db, fetcher), filled: true };
  } catch (error) {
    if (error instanceof ExchangeRateProviderError)
      return { rates: current, filled: false };
    throw error;
  }
}

/** 排程每天（台北日）更新一次；來源暫時失敗時保留既有匯率。 */
export async function refreshExchangeRatesIfDue(
  db: D1Database,
  fetcher: typeof fetch = fetch,
  now = new Date(),
) {
  const current = await listExchangeRates(db);
  if (!exchangeRateRefreshDue(current, now)) return current;
  try {
    return await refreshExchangeRates(db, fetcher);
  } catch (error) {
    if (error instanceof ExchangeRateProviderError) return current;
    throw error;
  }
}

export async function refreshExchangeRates(
  db: D1Database,
  fetcher: typeof fetch = fetch,
) {
  const provider = await fetchProviderRates(fetcher);
  const currencies = await getExchangeRateCurrencies(db);
  const rates = currencies.flatMap((currency) => {
    const providerRate = provider.rates[currency];
    if (
      providerRate == null &&
      !DEFAULT_EXCHANGE_CURRENCIES.includes(currency)
    ) {
      return [];
    }
    if (typeof providerRate !== "number" || !Number.isFinite(providerRate)) {
      throw new ExchangeRateProviderError(
        `Exchange rate provider did not return ${currency}.`,
      );
    }
    if (providerRate <= 0) {
      throw new ExchangeRateProviderError(
        `Exchange rate provider returned an invalid ${currency} rate.`,
      );
    }
    return [{ currency, rate: 1 / providerRate }];
  });

  await upsertExchangeRates(
    db,
    rates,
    new Date(provider.timeLastUpdateUnix * 1000).toISOString(),
  );
  return listExchangeRates(db);
}

async function fetchProviderRates(fetcher: typeof fetch) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetcher(EXCHANGE_RATE_API_URL, {
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
    } catch {
      throw new ExchangeRateProviderError();
    }

    if (!response.ok) {
      throw new ExchangeRateProviderError(
        `Exchange rate provider returned HTTP ${response.status}.`,
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new ExchangeRateProviderError(
        "Exchange rate provider returned invalid JSON.",
      );
    }

    const parsed = providerResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new ExchangeRateProviderError(
        "Exchange rate provider returned an invalid response.",
      );
    }

    return {
      rates: parsed.data.rates,
      timeLastUpdateUnix: parsed.data.time_last_update_unix,
    };
  } finally {
    clearTimeout(timeout);
  }
}
