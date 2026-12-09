/**
 * 手動登錄的美股持股。與現金收支的 `manual` 分開，避免淨值走勢把股票市值算進「其他資產」。
 * 同時是 `investment_positions.connector_id` 與 `net_worth_history.source`。
 */
export const MANUAL_US_HOLDING_SOURCE = "manual-us";

export const MANUAL_HOLDING_MARKETS = ["US"] as const;
export type ManualHoldingMarket = (typeof MANUAL_HOLDING_MARKETS)[number];

export const MANUAL_HOLDING_COST_CURRENCIES = ["USD", "TWD"] as const;
export type ManualHoldingCostCurrency =
  (typeof MANUAL_HOLDING_COST_CURRENCIES)[number];

export interface ManualHoldingInput {
  market: ManualHoldingMarket;
  /** 美股代號，例如 AAPL。寫入時轉成大寫。 */
  symbol: string;
  /** 區分同一代號的不同帳戶，例如券商複委託帳號。 */
  accountLabel: string;
  shares: number;
  avgCost: number;
  costCurrency: ManualHoldingCostCurrency;
}

export interface ManualHolding {
  id: string;
  market: ManualHoldingMarket;
  symbol: string;
  /** 報價來源提供的名稱；還沒有報價時為 null。 */
  name: string | null;
  accountLabel: string;
  shares: number;
  avgCost: number;
  costCurrency: ManualHoldingCostCurrency;
  /** 市值幣別。美股報價為美元。 */
  currency: "USD";
  lastPrice: number | null;
  /** 最近一次報價失敗的原因，已含「報價來源失敗」。成功時為 null。 */
  quoteError: string | null;
  /** 股數乘上最近報價，美元。還沒有報價時為 null，不計入淨資產。 */
  marketValue: number | null;
  pricedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
