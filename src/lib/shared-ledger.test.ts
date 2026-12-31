import assert from "node:assert/strict";
import test from "node:test";
import { defaultDraft, recordToDraft, toFinanceRecords, type EntryDraft } from "./finance-entry";
import { createLocalRepositories, createMemoryStorage } from "./local-repository";
import { addGyePayment, removeGyePayment, draftToSharedAsset, draftToSharedTransaction, sharedAssetTotals } from "./shared-ledger";

const TODAY = "2026-12-24";
const draft = (values: Partial<EntryDraft>): EntryDraft => ({ ...defaultDraft(), date: TODAY, ...values });

test("a shared expense and income keep only the fields of their own type", () => {
  const expense = draftToSharedTransaction(draft({ kind: "expense", title: " 장보기 ", amount: "84300", category: "식비", account: "생활비 카드", source: "마트" }), "e", "민지");
  assert.deepEqual(
    [expense.type, expense.memo, expense.category, expense.amount, expense.recordedBy, expense.incomeDetails],
    ["expense", "장보기", "식비", 84_300, "민지", undefined],
  );
  const income = draftToSharedTransaction(draft({ kind: "income", title: "생활비", amount: "1500000", source: "준호" }), "e", "민지", expense);
  assert.equal(income.type, "income");
  assert.equal(income.category, "수입");
  assert.equal(income.incomeDetails?.payer, "준호");
  assert.equal(income.expenseDetails, undefined);
});

test("only a 계 has a payout, and changing it to a 적금 drops the amount", () => {
  const form = draft({ kind: "savings", title: "가족 계", amount: "2400000", assetType: "gye", institution: "큰이모", monthlyContribution: "300000", payoutAmount: "3600000", maturityDate: "2027-04-01" });
  const gye = draftToSharedAsset(form, "a", "민지", TODAY);
  assert.deepEqual([gye.assetType, gye.balance, gye.monthlyContribution, gye.payoutAmount], ["gye", 2_400_000, 300_000, 3_600_000]);
  const savings = draftToSharedAsset({ ...form, assetType: "savings" }, "a", "민지", TODAY, gye);
  assert.deepEqual([savings.assetType, savings.payoutAmount], ["savings", undefined]);
  // The personal form starts at 예금, which this ledger does not have.
  assert.equal(draftToSharedAsset(draft({ kind: "savings", title: "적금", amount: "0" }), "b", undefined, TODAY).assetType, "savings");
});

test("editing a shared asset changes its name and amount, and closing it keeps the first date", () => {
  const stored = draftToSharedAsset(draft({ kind: "savings", title: "여행 적금", amount: "1000000", assetType: "savings" }), "a", "준호", TODAY);
  const [record] = toFinanceRecords([], [stored], [], TODAY);
  const form = { ...recordToDraft(record), title: "신혼여행 적금", amount: "1300000", status: "closed" as const };
  const closed = draftToSharedAsset(form, "a", record.recordedBy, TODAY, stored);
  assert.deepEqual([closed.accountName, closed.balance, closed.closedAt, closed.recordedBy], ["신혼여행 적금", 1_300_000, TODAY, "준호"]);
  assert.equal(draftToSharedAsset(form, "a", record.recordedBy, "2027-01-05", closed).closedAt, TODAY);
});

test("totals separate 적금, 계 and payout, and leave out closed accounts", () => {
  const records = toFinanceRecords([], [
    { id: "1", institution: "", accountName: "적금", assetType: "savings", balance: 100 },
    { id: "2", institution: "", accountName: "계", assetType: "gye", balance: 20, payoutAmount: 60 },
    { id: "3", institution: "", accountName: "끝난 계", assetType: "gye", balance: 500, payoutAmount: 900, closedAt: "2026-11-01" },
  ], [], TODAY);
  assert.deepEqual(sharedAssetTotals(records), { savings: 100, gye: 20, payout: 60 });
});

test("shared and personal records are stored apart", async () => {
  const storage = createMemoryStorage();
  const repositories = createLocalRepositories(storage);
  await repositories.sharedTransactions.upsert(draftToSharedTransaction(draft({ title: "월세", amount: "750000" }), "rent", "준호"));
  await repositories.sharedAssets.upsert(draftToSharedAsset(draft({ kind: "savings", title: "적금", amount: "1" }), "saving", "준호", TODAY));
  assert.deepEqual([await repositories.transactions.list(), await repositories.savingsAccounts.list()], [[], []]);
  const reopened = createLocalRepositories(storage);
  assert.equal((await reopened.sharedTransactions.get("rent"))?.recordedBy, "준호");
  assert.equal((await reopened.sharedAssets.list()).length, 1);
});

test("a monthly 계 payment is recorded once a month, can be undone and survives editing", () => {
  const gye = { id: "g", institution: "", accountName: "계", assetType: "gye" as const, balance: 100, monthlyContribution: 30 };
  const paid = addGyePayment(gye, TODAY);
  assert.deepEqual([paid.balance, paid.payments], [130, [{ date: TODAY, amount: 30 }]]);
  assert.equal(addGyePayment(paid, "2026-12-31"), paid);
  assert.equal(addGyePayment(paid, "2027-01-02").balance, 160);
  assert.deepEqual(addGyePayment(paid, "2026-11-24").payments?.map((payment) => payment.date), ["2026-11-24", TODAY]);
  const [record] = toFinanceRecords([], [paid], [], TODAY);
  assert.deepEqual(draftToSharedAsset(recordToDraft(record), "g", undefined, TODAY, paid).payments, paid.payments);
  assert.deepEqual([removeGyePayment(paid, TODAY).balance, removeGyePayment(paid, TODAY).payments], [100, []]);
});
