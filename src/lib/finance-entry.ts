import type { SavingsAssetType, SharedAsset, SharedTransaction, StockOrder } from "./domain";
import { addMonths, localDate, savingsStatus, type AssetStatus } from "./finance-display";

export type EntryKind =
  | "expense"
  | "income"
  | "salary"
  | "side-income"
  | "savings"
  | "stock-order";
export type FinanceRecord = {
  id: string;
  kind: EntryKind;
  title: string;
  amount: number;
  date: string;
  category?: string;
  source?: string;
  institution?: string;
  account?: string;
  maturityDate?: string;
  status?: AssetStatus;
  note?: string;
  assetType?: SavingsAssetType;
  monthlyContribution?: number;
  principal?: number;
  balance?: number;
  principalOrBalance?: number;
  payMonth?: string;
  paymentDate?: string;
  netAmount?: number;
  count?: number;
  workItemId?: string;
  side?: "buy" | "sell";
  currency?: string;
  ticker?: string;
  quantity?: number;
  unitPrice?: number;
  /** Shared ledger only: the lump sum a 계 pays out, and who added the row. */
  payoutAmount?: number;
  payments?: SharedAsset["payments"];
  recordedBy?: string;
};

export type EntryDraft = {
  kind: EntryKind;
  title: string;
  amount: string;
  date: string;
  category: string;
  source: string;
  institution: string;
  account: string;
  maturityDate: string;
  assetType: SavingsAssetType;
  monthlyContribution: string;
  payoutAmount: string;
  balance: string;
  status: AssetStatus;
  note: string;
  payMonth: string;
  paymentDate: string;
  netAmount: string;
  count: string;
  workItemId: string;
  principalOrBalance: string;
  side: "buy" | "sell";
  currency: string;
  ticker: string;
  quantity: string;
  unitPrice: string;
};

const currentDate = localDate;
const currentMonth = () => currentDate().slice(0, 7);

export const expenseCategories = [
  "식비",
  "교통",
  "주거·관리비",
  "건강·의료",
  "문화·여가",
  "쇼핑",
  "교육",
  "기타",
];

export const draftAmount = (draft: EntryDraft): number =>
  draft.kind === "stock-order"
    ? Number(draft.quantity) * Number(draft.unitPrice)
    : Number(draft.kind === "salary" ? draft.netAmount : draft.amount);

export const defaultDraft = (kind: EntryKind = "expense"): EntryDraft => ({
  kind,
  title: "",
  amount: "",
  date: currentDate(),
  category: expenseCategories[0],
  source: "",
  institution: "",
  account: "",
  maturityDate: addMonths(currentDate(), 12),
  assetType: "deposit",
  monthlyContribution: "",
  payoutAmount: "",
  balance: "",
  status: "active",
  note: "",
  payMonth: currentMonth(),
  paymentDate: currentDate(),
  netAmount: "",
  count: "1",
  workItemId: "",
  principalOrBalance: "",
  side: "buy",
  currency: "KRW",
  ticker: "",
  quantity: "",
  unitPrice: "",
});

export const recordToDraft = (record: FinanceRecord): EntryDraft => ({
  kind: record.kind,
  title: record.title,
  amount: String(record.principal ?? record.amount),
  date: record.date,
  category: record.category ?? expenseCategories[0],
  source: record.source ?? "",
  institution: record.institution ?? "",
  account: record.account ?? "",
  // An account saved without a maturity date must not gain one from an edit.
  maturityDate: record.maturityDate ?? (record.kind === "savings" ? "" : addMonths(record.date, 12)),
  assetType: record.assetType ?? "deposit",
  monthlyContribution: record.monthlyContribution !== undefined ? String(record.monthlyContribution) : "",
  payoutAmount: record.payoutAmount !== undefined ? String(record.payoutAmount) : "",
  balance: record.balance === undefined ? "" : String(record.balance),
  status: record.status ?? "active",
  note: record.note ?? "",
  payMonth: record.payMonth ?? record.date.slice(0, 7),
  paymentDate: record.paymentDate ?? record.date,
  netAmount: record.netAmount !== undefined ? String(record.netAmount) : String(record.amount),
  count: record.count !== undefined ? String(record.count) : "1",
  workItemId: record.workItemId ?? "",
  principalOrBalance: record.principalOrBalance !== undefined ? String(record.principalOrBalance) : "",
  side: record.side ?? "buy",
  currency: record.currency || "KRW",
  ticker: record.ticker ?? "",
  quantity: record.quantity !== undefined ? String(record.quantity) : "",
  unitPrice: record.unitPrice !== undefined ? String(record.unitPrice) : "",
});

/**
 * One list for both ledgers. The shared row types only add optional fields, so
 * a personal record passes through with those left empty.
 */
export function toFinanceRecords(
  transactions: SharedTransaction[],
  accounts: SharedAsset[],
  stockOrders: StockOrder[],
  today: string,
): FinanceRecord[] {
  const transactionRecords = transactions.map((transaction): FinanceRecord => {
    const incomeSource = transaction.incomeDetails?.source;
    const kind: EntryKind = transaction.type === "expense" ? "expense" : incomeSource === "salary" ? "salary" : incomeSource === "side-income" ? "side-income" : "income";
    return {
      id: transaction.id,
      kind,
      title: transaction.memo,
      amount: transaction.amount,
      date: transaction.date,
      category: transaction.category,
      source: transaction.type === "expense" ? transaction.expenseDetails?.merchant : transaction.incomeDetails?.employer || transaction.incomeDetails?.payer || transaction.incomeDetails?.sourceName,
      account: transaction.type === "expense" ? transaction.expenseDetails?.paymentMethod : transaction.incomeDetails?.paymentDate,
      payMonth: transaction.incomeDetails?.month,
      count: transaction.incomeDetails?.count,
      netAmount: transaction.incomeDetails?.netAmount,
      workItemId: transaction.workItemId ?? transaction.incomeDetails?.workItemId,
      note: transaction.type === "expense" ? transaction.expenseDetails?.note : transaction.incomeDetails?.note,
      recordedBy: transaction.recordedBy,
    };
  });
  const accountRecords = accounts.map((account): FinanceRecord => ({
    id: account.id,
    kind: "savings",
    title: account.accountName,
    amount: account.balance ?? account.principal ?? 0,
    date: account.startDate || account.createdAt?.slice(0, 10) || today,
    institution: account.institution,
    account: account.accountName,
    maturityDate: account.maturityDate,
    assetType: account.assetType,
    monthlyContribution: account.monthlyContribution,
    payoutAmount: account.payoutAmount,
    payments: account.payments,
    principal: account.principal,
    balance: account.balance,
    status: savingsStatus(account, today),
    note: account.memo,
    recordedBy: account.recordedBy,
  }));
  const stockRecords = stockOrders.map((order): FinanceRecord => ({
    id: order.id,
    kind: "stock-order",
    title: order.name || `${order.ticker} ${order.side === "buy" ? "매수" : "매도"}`,
    amount: order.totalAmount,
    date: order.orderDate,
    institution: order.broker,
    ticker: order.ticker,
    side: order.side,
    quantity: order.quantity,
    unitPrice: order.unitPrice,
    principalOrBalance: order.principalOrBalance,
    currency: order.currency,
    note: order.memo,
  }));
  return [...transactionRecords, ...accountRecords, ...stockRecords].sort((left, right) => right.date.localeCompare(left.date));
}
