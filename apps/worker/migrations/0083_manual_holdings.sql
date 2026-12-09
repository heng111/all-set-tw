CREATE TABLE manual_holdings (
  id TEXT PRIMARY KEY NOT NULL,
  market TEXT NOT NULL CHECK (market = 'US'),
  symbol TEXT NOT NULL CHECK (length(symbol) BETWEEN 1 AND 10),
  name TEXT,
  account_label TEXT NOT NULL CHECK (length(account_label) BETWEEN 1 AND 40),
  shares REAL NOT NULL CHECK (shares > 0),
  avg_cost REAL NOT NULL CHECK (avg_cost >= 0),
  cost_currency TEXT NOT NULL CHECK (cost_currency IN ('USD', 'TWD')),
  last_price REAL CHECK (last_price IS NULL OR last_price > 0),
  priced_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_manual_holdings_account_symbol
  ON manual_holdings (market, symbol, account_label);
