<script lang="ts">
  import {
    createMutation,
    createQuery,
    useQueryClient,
  } from "@tanstack/svelte-query";
  import { Pencil, Plus, RefreshCw, Trash2 } from "@lucide/svelte";
  import Icon from "@/shared/ui/Icon.svelte";
  import type { ManualHolding } from "@taiwan-fin-hub/shared";
  import {
    exchangeRatesQuery,
    manualHoldingsQuery,
  } from "@/data/assets/queries";
  import type { ApiClient } from "@/shared/api/client";
  import { messageFromError } from "@/shared/api/client";
  import { queryKeys } from "@/shared/api/query-keys";
  import { formatCurrency } from "@/shared/format/financial";
  import {
    formatInvestmentCurrency,
    formatInvestmentQuantity,
  } from "../model/investment-display";
  import Button from "@/shared/ui/Button.svelte";
  import Input from "@/shared/ui/Input.svelte";
  import Select from "@/shared/ui/Select.svelte";

  let { api }: { api: ApiClient } = $props();
  const qc = useQueryClient();
  const holdings = createQuery(() => manualHoldingsQuery(() => api));
  const rates = createQuery(() => exchangeRatesQuery(() => api));

  let editing = $state<ManualHolding | null>(null);
  let adding = $state(false);
  let confirmingId = $state<string | null>(null);
  let formError = $state("");
  let form = $state({
    symbol: "",
    accountLabel: "",
    shares: "",
    avgCost: "",
    costCurrency: "USD",
  });

  const usdRate = $derived(
    rates.data?.find((rate) => rate.currency === "USD")?.rateTwd,
  );
  const editorOpen = $derived(adding || editing !== null);

  function resetForm() {
    form = {
      symbol: "",
      accountLabel: "",
      shares: "",
      avgCost: "",
      costCurrency: "USD",
    };
    formError = "";
  }

  function openAdd() {
    editing = null;
    confirmingId = null;
    resetForm();
    adding = true;
  }

  function openEdit(holding: ManualHolding) {
    adding = false;
    confirmingId = null;
    formError = "";
    editing = holding;
    form = {
      symbol: holding.symbol,
      accountLabel: holding.accountLabel,
      shares: String(holding.shares),
      avgCost: String(holding.avgCost),
      costCurrency: holding.costCurrency,
    };
  }

  function closeEditor() {
    adding = false;
    editing = null;
    formError = "";
  }

  function parsedForm() {
    const shares = Number(form.shares);
    const avgCost = Number(form.avgCost);
    if (!form.symbol.trim() || !form.accountLabel.trim())
      return "請填寫代號與帳戶名稱。";
    if (!Number.isFinite(shares) || shares <= 0) return "股數須大於 0。";
    if (!Number.isFinite(avgCost) || avgCost < 0) return "平均成本不可為負。";
    return {
      market: "US" as const,
      symbol: form.symbol.trim(),
      accountLabel: form.accountLabel.trim(),
      shares,
      avgCost,
      costCurrency: form.costCurrency as "USD" | "TWD",
    };
  }

  function invalidate() {
    return Promise.all([
      qc.invalidateQueries({ queryKey: queryKeys.manualHoldings }),
      qc.invalidateQueries({ queryKey: queryKeys.investments }),
      qc.invalidateQueries({ queryKey: queryKeys.exchangeRates }),
      qc.invalidateQueries({ queryKey: queryKeys.netWorthHistory }),
      qc.invalidateQueries({ queryKey: queryKeys.summary }),
    ]);
  }

  const save = createMutation(() => ({
    mutationFn: async () => {
      const body = parsedForm();
      if (typeof body === "string") throw new Error(body);
      if (editing) await api.put(`/api/manual-holdings/${editing.id}`, body);
      else await api.post("/api/manual-holdings", body);
    },
    onSuccess: async () => {
      await invalidate();
      closeEditor();
    },
    onError: (error) => {
      formError = messageFromError(error);
    },
  }));

  const remove = createMutation(() => ({
    mutationFn: (id: string) => api.delete(`/api/manual-holdings/${id}`),
    onSuccess: async () => {
      confirmingId = null;
      await invalidate();
    },
    onError: (error) => {
      formError = messageFromError(error);
    },
  }));

  const refresh = createMutation(() => ({
    mutationFn: () => api.post<ManualHolding[]>("/api/manual-holdings/refresh"),
    onSuccess: async (rows) => {
      formError = rows.find((row) => row.quoteError)?.quoteError ?? "";
      await invalidate();
    },
    onError: (error) => {
      formError = messageFromError(error);
    },
  }));

  function twdValue(holding: ManualHolding) {
    if (holding.marketValue == null || !usdRate) return null;
    return holding.marketValue * usdRate;
  }
</script>

<section class="border-b border-ink/8 py-3" aria-label="手動美股">
  <div class="flex items-start justify-between gap-3">
    <div>
      <h3 class="text-sm font-semibold">手動美股</h3>
      <p class="mt-0.5 text-caption text-subtle">
        集保不含複委託。在這裡登錄美股代號、股數與平均成本，排程每個台北日更新報價並以
        USD/TWD 計入投資與淨資產。
      </p>
    </div>
    <div class="flex shrink-0 gap-2">
      {#if (holdings.data?.length ?? 0) > 0}
        <Button
          variant="outline"
          size="sm"
          disabled={refresh.isPending}
          onclick={() => refresh.mutate()}
        >
          <Icon icon={RefreshCw} size="sm" />
          {refresh.isPending ? "更新中…" : "更新股價"}
        </Button>
      {/if}
      <Button variant="outline" size="sm" onclick={openAdd}>
        <Icon icon={Plus} size="sm" />
        新增
      </Button>
    </div>
  </div>

  {#if formError && !editorOpen}
    <p class="mt-2 text-sm text-coral" role="alert">{formError}</p>
  {/if}

  {#if holdings.isPending}
    <p class="py-4 text-sm text-subtle">正在載入手動持股。</p>
  {:else if holdings.isError}
    <p class="py-4 text-sm text-coral">手動持股暫時無法載入。</p>
  {:else if (holdings.data?.length ?? 0) === 0 && !editorOpen}
    <p class="py-4 text-sm text-subtle">尚未登錄美股。</p>
  {:else}
    <div class="mt-2 divide-y divide-ink/8">
      {#each holdings.data ?? [] as holding (holding.id)}
        <div
          class="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 py-2.5"
        >
          <div class="min-w-0">
            <p class="break-words text-sm font-semibold">
              {holding.symbol}
              {#if holding.name}
                <span class="font-medium text-subtle">{holding.name}</span>
              {/if}
            </p>
            <p class="mt-0.5 text-caption text-subtle">
              {holding.accountLabel} · {formatInvestmentQuantity(
                holding.shares,
              )} 股 · 成本 {formatInvestmentCurrency(
                holding.avgCost,
                holding.costCurrency,
              )}
              {#if holding.lastPrice != null}
                · 報價 {formatInvestmentCurrency(holding.lastPrice, "USD")}
              {/if}
            </p>
          </div>
          <div class="text-right">
            <p class="text-sm font-medium tabular-nums text-steel">
              {holding.marketValue == null
                ? "尚無報價"
                : formatInvestmentCurrency(holding.marketValue, "USD")}
            </p>
            <p class="mt-0.5 text-caption tabular-nums text-subtle">
              {#if holding.marketValue == null}
                淨資產暫不計入
              {:else if twdValue(holding) == null}
                缺少 USD 匯率
              {:else}
                {formatCurrency(twdValue(holding) ?? 0)}
              {/if}
            </p>
            {#if holding.quoteError}
              <p class="mt-1 text-caption text-coral" role="alert">
                {holding.quoteError}
              </p>
            {/if}
            <div class="mt-1 flex justify-end gap-1">
              <Button
                variant="ghost"
                size="icon"
                aria-label={`編輯 ${holding.symbol}`}
                onclick={() => openEdit(holding)}
              >
                <Icon icon={Pencil} size="sm" />
              </Button>
              {#if confirmingId === holding.id}
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={remove.isPending}
                  onclick={() => remove.mutate(holding.id)}
                >
                  刪除
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onclick={() => (confirmingId = null)}
                >
                  取消
                </Button>
              {:else}
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`刪除 ${holding.symbol}`}
                  onclick={() => (confirmingId = holding.id)}
                >
                  <Icon icon={Trash2} size="sm" />
                </Button>
              {/if}
            </div>
          </div>
        </div>
      {/each}
    </div>
  {/if}

  {#if editorOpen}
    <form
      class="mt-3 grid gap-3 rounded-xl border border-ink/10 p-3"
      onsubmit={(event) => {
        event.preventDefault();
        const body = parsedForm();
        if (typeof body === "string") {
          formError = body;
          return;
        }
        formError = "";
        save.mutate();
      }}
    >
      <p class="text-sm font-semibold">{editing ? "編輯持股" : "新增美股"}</p>
      <div class="grid gap-3 sm:grid-cols-2">
        <label class="grid gap-1 text-caption text-subtle">
          代號
          <Input
            bind:value={form.symbol}
            required
            maxlength={10}
            autocomplete="off"
          />
        </label>
        <label class="grid gap-1 text-caption text-subtle">
          帳戶名稱
          <Input
            bind:value={form.accountLabel}
            required
            maxlength={40}
            autocomplete="off"
          />
        </label>
        <label class="grid gap-1 text-caption text-subtle">
          股數
          <Input
            bind:value={form.shares}
            type="number"
            min="0"
            step="any"
            required
          />
        </label>
        <label class="grid gap-1 text-caption text-subtle">
          平均成本
          <Input
            bind:value={form.avgCost}
            type="number"
            min="0"
            step="any"
            required
          />
        </label>
        <label class="grid gap-1 text-caption text-subtle">
          成本幣別
          <Select bind:value={form.costCurrency}>
            <option value="USD">USD</option>
            <option value="TWD">TWD</option>
          </Select>
        </label>
        <label class="grid gap-1 text-caption text-subtle">
          市場
          <Select value="US" disabled>
            <option value="US">美股</option>
          </Select>
        </label>
      </div>
      {#if formError}
        <p class="text-sm text-coral" role="alert">{formError}</p>
      {/if}
      <div class="flex justify-end gap-2">
        <Button variant="ghost" type="button" onclick={closeEditor}>取消</Button
        >
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? "儲存中…" : "儲存"}
        </Button>
      </div>
    </form>
  {/if}
</section>
