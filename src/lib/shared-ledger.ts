/**
 * What the shared ledger keeps: 수입, 지출 and two kinds of asset, 적금 and 계.
 * It has no payroll, stock or work records, so its form maps to storage on its
 * own instead of reusing the personal one.
 */

import type { SavingsAssetType, SharedAsset, SharedTransaction } from "./domain";
import { draftAmount, type EntryDraft, type FinanceRecord } from "./finance-entry";

export const isGye = (item: { assetType?: SavingsAssetType }) => item.assetType === "gye";

/** The shared form offers two types, so whatever is not a 계 is a 적금. */
export const sharedAssetLabel = (item: { assetType?: SavingsAssetType }) => (isGye(item) ? "계" : "적금");

const optionalText = (value: string) => value.trim() || undefined;
const optionalAmount = (value: string) => (value === "" ? undefined : Number(value));

export function draftToSharedTransaction(
  draft: EntryDraft,
  id: string,
  recordedBy: string | undefined,
  existing?: SharedTransaction,
): SharedTransaction {
  const expense = draft.kind === "expense";
  return {
    ...existing,
    id,
    source: existing?.source ?? "manual",
    type: expense ? "expense" : "income",
    category: expense ? draft.category : "수입",
    amount: draftAmount(draft),
    memo: draft.title.trim(),
    date: draft.date,
    recordedBy,
    expenseDetails: expense
      ? { paymentMethod: optionalText(draft.account), merchant: optionalText(draft.source), note: optionalText(draft.note) }
      : undefined,
    incomeDetails: expense
      ? undefined
      : { source: "other", payer: optionalText(draft.source), paymentDate: optionalText(draft.account), note: optionalText(draft.note) },
  };
}

export function draftToSharedAsset(
  draft: EntryDraft,
  id: string,
  recordedBy: string | undefined,
  today: string,
  existing?: SharedAsset,
): SharedAsset {
  const gye = isGye(draft);
  return {
    ...existing,
    id,
    source: existing?.source ?? "manual",
    institution: draft.institution.trim(),
    accountName: draft.title.trim(),
    assetType: gye ? "gye" : "savings",
    balance: draftAmount(draft),
    monthlyContribution: optionalAmount(draft.monthlyContribution),
    payoutAmount: gye ? optionalAmount(draft.payoutAmount) : undefined,
    startDate: draft.date,
    maturityDate: draft.maturityDate || undefined,
    closedAt: draft.status === "closed" ? existing?.closedAt || today : undefined,
    memo: optionalText(draft.note),
    recordedBy,
  };
}

/** Totals of what is still running; a closed account no longer holds money. */
export function sharedAssetTotals(records: FinanceRecord[]) {
  const totals = { savings: 0, gye: 0, payout: 0 };
  for (const record of records) {
    if (record.kind !== "savings" || record.status === "closed") continue;
    if (isGye(record)) {
      totals.gye += record.amount;
      totals.payout += record.payoutAmount ?? 0;
    } else {
      totals.savings += record.amount;
    }
  }
  return totals;
}
