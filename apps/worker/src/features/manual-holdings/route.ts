import type { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { ManualHolding } from "@taiwan-fin-hub/shared";
import type { AppBindings } from "../../platform/env";
import { honoFactory } from "../../platform/hono";
import { jsonError } from "../../platform/http";
import { validationHook } from "../../platform/validation";
import {
  DuplicateManualHoldingError,
  ManualHoldingNotFoundError,
  addManualHolding,
  editManualHolding,
  getManualHoldings,
  refreshDueManualHoldings,
  removeManualHolding,
} from "./service";

const symbolSchema = z
  .string()
  .trim()
  .min(1)
  .max(10)
  .transform((value) => value.toUpperCase())
  .refine((value) => /^[A-Z][A-Z0-9.-]*$/.test(value), "Invalid US ticker.");
const accountLabelSchema = z.string().trim().min(1).max(40);
const sharesSchema = z.number().positive().finite().max(1_000_000_000);
const avgCostSchema = z.number().nonnegative().finite().max(1_000_000_000);
const costCurrencySchema = z.enum(["USD", "TWD"]);
const createSchema = z.object({
  market: z.literal("US"),
  symbol: symbolSchema,
  accountLabel: accountLabelSchema,
  shares: sharesSchema,
  avgCost: avgCostSchema,
  costCurrency: costCurrencySchema,
});
const updateSchema = z
  .object({
    market: z.literal("US").optional(),
    symbol: symbolSchema.optional(),
    accountLabel: accountLabelSchema.optional(),
    shares: sharesSchema.optional(),
    avgCost: avgCostSchema.optional(),
    costCurrency: costCurrencySchema.optional(),
  })
  .refine((body) => Object.keys(body).length > 0);

export const manualHoldingRoutes = honoFactory.createApp();
registerManualHoldingRoutes(manualHoldingRoutes);

function holdingError(error: unknown): Response {
  if (error instanceof ManualHoldingNotFoundError)
    return jsonError("MANUAL_HOLDING_NOT_FOUND", error.message, 404);
  if (error instanceof DuplicateManualHoldingError)
    return jsonError("INVALID_REQUEST", error.message, 409);
  throw error;
}

function registerManualHoldingRoutes(api: Hono<AppBindings>) {
  api.get("/manual-holdings", async (c) =>
    c.json((await getManualHoldings(c.env.DB)) satisfies ManualHolding[]),
  );

  api.post(
    "/manual-holdings",
    zValidator(
      "json",
      createSchema,
      validationHook("INVALID_REQUEST", "手動持股的內容不正確。"),
    ),
    async (c) => {
      try {
        const id = await addManualHolding(c.env.DB, c.req.valid("json"), {
          quoteSource: c.env.STOCK_QUOTE_SOURCE,
        });
        return c.json({ id });
      } catch (error) {
        return holdingError(error);
      }
    },
  );

  api.post("/manual-holdings/refresh", async (c) =>
    c.json(
      await refreshDueManualHoldings(c.env.DB, {
        quoteSource: c.env.STOCK_QUOTE_SOURCE,
        force: true,
      }),
    ),
  );

  api.put(
    "/manual-holdings/:id",
    zValidator(
      "json",
      updateSchema,
      validationHook("INVALID_REQUEST", "手動持股的內容不正確。"),
    ),
    async (c) => {
      try {
        await editManualHolding(
          c.env.DB,
          c.req.param("id"),
          c.req.valid("json"),
          { quoteSource: c.env.STOCK_QUOTE_SOURCE },
        );
        return c.json({ success: true });
      } catch (error) {
        return holdingError(error);
      }
    },
  );

  api.delete("/manual-holdings/:id", async (c) => {
    try {
      await removeManualHolding(c.env.DB, c.req.param("id"));
      return c.json({ success: true });
    } catch (error) {
      return holdingError(error);
    }
  });
}
