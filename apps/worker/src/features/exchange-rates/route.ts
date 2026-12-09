import type { Hono } from "hono";
import type { AppBindings } from "../../platform/env";
import { honoFactory } from "../../platform/hono";
import { isDemoMode, jsonError } from "../../platform/http";
import { refreshDueManualHoldings } from "../manual-holdings/service";
import {
  ExchangeRateProviderError,
  ensureUsdExchangeRate,
  getExchangeRateCurrencies,
  getExchangeRates,
  refreshExchangeRates,
} from "./service";

export const exchangeRateRoutes = honoFactory.createApp();
registerExchangeRateRoutes(exchangeRateRoutes);

function registerExchangeRateRoutes(api: Hono<AppBindings>) {
  api.get("/exchange-rates", async (c) => {
    if (isDemoMode(c.env)) return c.json(await getExchangeRates(c.env.DB));
    // 外幣餘額被排除，是因為還沒有 USD 匯率。讀取時補上，並把已有報價的手動美股換算進走勢。
    const ensured = await ensureUsdExchangeRate(c.env.DB);
    if (ensured.filled)
      await refreshDueManualHoldings(c.env.DB, {
        quoteSource: c.env.STOCK_QUOTE_SOURCE,
      });
    return c.json(ensured.rates);
  });

  api.get("/exchange-rates/currencies", async (c) =>
    c.json(await getExchangeRateCurrencies(c.env.DB)),
  );

  api.post("/exchange-rates/refresh", async (c) => {
    try {
      return c.json(await refreshExchangeRates(c.env.DB));
    } catch (error) {
      if (error instanceof ExchangeRateProviderError) {
        return jsonError(
          "EXCHANGE_RATE_PROVIDER_UNAVAILABLE",
          "匯率資料來源暫時無法取得，請稍後再試。",
          502,
        );
      }
      throw error;
    }
  });
}
