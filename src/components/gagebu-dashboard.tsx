"use client";

import { AuthAccountControls, useAccountName } from "@/components/auth-gate";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ChangeEvent, FormEvent } from "react";
import {
  createEntityId,
  DEFAULT_WORK_CATEGORY,
  sortWorkCategories,
  type WorkCategory,
  type WorkCategoryRecord,
  type SavingsAccount,
  type SavingsAssetType,
  type SharedAsset,
  type SharedTransaction,
  type StockOrder,
  type RecordSource,
  type Transaction as DomainTransaction,
  type WorkItem as DomainWorkItem,
} from "@/lib/domain";
import {
  categorySubLabel,
  formatMoney,
  isAssetInYear,
  nextMonthOf,
  previousMonthOf,
  relativeDay,
  totalByCurrency,
  localDate,
  sortTasksByDeadline,
  type AssetStatus,
  isTaskInPeriod,
  taskDueDate,
  taskNextStatus,
  taskStatus,
  taskStatusLabels,
  taskStatusOptions,
} from "@/lib/finance-display";
import { defaultDraft, recordToDraft, draftAmount, expenseCategories, toFinanceRecords, type EntryKind, type EntryDraft, type FinanceRecord } from "@/lib/finance-entry";
import { addGyePayment, paidInMonth, removeGyePayment, draftToSharedAsset, draftToSharedTransaction, isGye, sharedAssetLabel, sharedAssetTotals } from "@/lib/shared-ledger";
import { workCategoryFor, workCategoryName } from "@/lib/work-categories";
import { createDemoRepositories } from "@/lib/demo-data";
import { isFirebaseConfigured } from "@/lib/firebase";
import { createDataRepositories } from "@/lib/repositories";
import {
  importXlsxFile,
  previewXlsxImport,
  type XlsxImportPreview,
} from "@/lib/xlsx-import";
import { Icon, type IconName } from "./icons";
import ThemeToggle from "./theme-toggle";
import { FormError, useDialogFocus } from "./dialog";
import BackupModal from "./backup-modal";

export type ViewKey = "overview" | "transactions" | "assets" | "tasks";
type LedgerKey = "personal" | "shared";
export type { AssetStatus };
export type WorkStatus = ReturnType<typeof taskStatus>;

type WorkItem = DomainWorkItem;
const currentDate = localDate;
const currentMonth = () => currentDate().slice(0, 7);
const currentYear = () => currentDate().slice(0, 4);

const entryLabels: Record<EntryKind, string> = {
  expense: "지출",
  income: "수입",
  salary: "급여",
  "side-income": "부수입",
  savings: "예금·적금",
  "stock-order": "주식 주문",
};

const entryIcons: Record<EntryKind, IconName> = {
  expense: "arrow-down",
  income: "arrow-up",
  salary: "briefcase",
  "side-income": "sparkles",
  savings: "wallet",
  "stock-order": "pie-chart",
};

const entryTones: Record<EntryKind, string> = {
  expense: "rose",
  income: "emerald",
  salary: "emerald",
  "side-income": "amber",
  savings: "sky",
  "stock-order": "violet",
};

type EntryOption = { kind: EntryKind; label: string; icon: IconName; assetType?: SavingsAssetType };
const entryOption = (kind: EntryKind): EntryOption => ({ kind, label: entryLabels[kind], icon: entryIcons[kind] });

/** 주식 주문은 더 이상 새로 만들 수 없고, 기존 기록을 수정할 때만 유형으로 남는다. */
const personalEntryOptions = (["expense", "income", "salary", "side-income", "savings"] as const).map(entryOption);

/** 적금과 계는 모두 자산으로 저장되고, 입력 항목의 이름만 다르다. */
const sharedEntryOptions: EntryOption[] = [
  entryOption("expense"),
  entryOption("income"),
  { ...entryOption("savings"), label: "적금", assetType: "savings" },
  { ...entryOption("savings"), label: "계", icon: "users", assetType: "gye" },
];

const recordLabel = (record: FinanceRecord, shared: boolean) =>
  shared && record.kind === "savings" ? sharedAssetLabel(record) : entryLabels[record.kind];
const recordIcon = (record: FinanceRecord): IconName => (isGye(record) ? "users" : entryIcons[record.kind]);

const assetStatusLabels: Record<AssetStatus, string> = {
  active: "운영 중",
  "maturity-soon": "만기 임박",
  matured: "만기 도래",
  closed: "종료",
};

/** The only statuses a user picks; the rest follow from the maturity date. */
const savingsStatusOptions: AssetStatus[] = ["active", "closed"];

const currency = (value: number, currencyCode?: string) => formatMoney(value, currencyCode);

const compactCurrency = (value: number) => {
  const absolute = Math.abs(value);
  if (absolute >= 100_000_000) return `${(value / 100_000_000).toFixed(1)}억`;
  if (absolute >= 10_000) return `${Math.round(value / 10_000).toLocaleString("ko-KR")}만`;
  return currency(value);
};

/** "12월 25일 금요일": the heading over one day's rows. */
const dayText = (value: string) => {
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "long" });
};

const demoNotice = "데모 화면이에요. 새로고침하면 처음으로 돌아가요.";

const pillButton = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full px-4 text-sm transition focus:outline-none focus-visible:ring-2 focus-visible:ring-focus lg:min-h-10";
/** The one filled button on a screen. */
const primaryButton = `${pillButton} bg-primary font-bold text-primary-ink hover:bg-primary-strong`;
const quietButton = `${pillButton} bg-card-strong text-body hover:bg-hover`;

const dateText = (value?: string) => {
  if (!value) return "날짜 없음";
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString("ko-KR", {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
};

const monthText = (value: string) => {
  const date = new Date(`${value}-01T00:00:00`);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString("ko-KR", { year: "numeric", month: "long" });
};

/** Falls back to the full label rather than printing "0월" for an empty input. */
const shortMonth = (value: string) =>
  /^\d{4}-\d{2}$/.test(value) ? `${Number(value.slice(5, 7))}월` : monthText(value);

/** These records keep the day the money arrived where an expense keeps how it was paid. */
const incomeKinds: EntryKind[] = ["income", "salary", "side-income"];

const taskTones: Partial<Record<WorkStatus, string>> = {
  planned: "amber",
  "in-progress": "sky",
  sent: "violet",
  paid: "emerald",
  cancelled: "rose",
};

function toneClasses(tone: string, soft = false) {
  const map: Record<string, string> = {
    rose: soft ? "bg-rose-400/20 text-rose-200" : "bg-rose-400 text-rose-950",
    emerald: soft ? "bg-emerald-400/25 text-emerald-200" : "bg-emerald-400 text-emerald-950",
    amber: soft ? "bg-amber-400/25 text-amber-200" : "bg-amber-400 text-amber-950",
    sky: soft ? "bg-sky-400/25 text-sky-200" : "bg-sky-400 text-sky-950",
    violet: soft ? "bg-violet-400/25 text-violet-200" : "bg-violet-400 text-violet-950",
  };
  return map[tone] ?? map.emerald;
}

function StatusBadge({ status }: { status?: AssetStatus | WorkStatus }) {
  const labels: Record<string, string> = { ...assetStatusLabels, ...taskStatusLabels };
  const styles: Record<string, string> = {
    active: "bg-emerald-400/20 text-emerald-200",
    "maturity-soon": "bg-amber-400/20 text-amber-200",
    matured: "bg-rose-400/20 text-rose-200",
    closed: "bg-card-strong text-body",
    planned: "bg-card-strong text-body",
    "in-progress": "bg-sky-400/20 text-sky-200",
    sent: "bg-violet-400/20 text-violet-200",
    paid: "bg-emerald-400/20 text-emerald-200",
    cancelled: "bg-rose-400/20 text-rose-200",
  };
  if (!status) return null;
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium ${styles[status]}`}
    >
      <span className="mr-1.5 h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
      {labels[status]}
    </span>
  );
}

function SideBadge({ side }: { side: "buy" | "sell" }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium ${toneClasses("violet", true)}`}>
      {side === "buy" ? "매수" : "매도"}
    </span>
  );
}

function KindBadge({ record, shared }: { record: FinanceRecord; shared: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-body">
      <span className={`flex h-6 w-6 items-center justify-center rounded-xl ${toneClasses(entryTones[record.kind], true)}`}>
        <Icon name={recordIcon(record)} size={13} />
      </span>
      {recordLabel(record, shared)}
    </span>
  );
}

const ledgerLabels: Record<LedgerKey, string> = { personal: "내 가계부", shared: "공동가계부" };

function LedgerSwitch({ ledger, onChange }: { ledger: LedgerKey; onChange: (ledger: LedgerKey) => void }) {
  return (
    <div role="group" aria-label="가계부 선택" className="flex flex-1 items-center gap-1 rounded-full bg-card-strong p-1">
      {(Object.keys(ledgerLabels) as LedgerKey[]).map((key) => (
        <button key={key} type="button" onClick={() => onChange(key)} aria-pressed={ledger === key} className={`min-h-11 flex-1 whitespace-nowrap rounded-full px-2 text-sm transition focus:outline-none focus-visible:ring-2 focus-visible:ring-focus lg:min-h-10 ${ledger === key ? "bg-hero font-bold text-hero-ink shadow-sm" : "text-muted hover:text-ink"}`}>{ledgerLabels[key]}</button>
      ))}
    </div>
  );
}

function SectionHeading({ title, action }: { title: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-extrabold text-ink">{title}</h2>
      {action}
    </div>
  );
}

function EmptyState({
  icon = "file",
  title,
  description,
  action,
}: {
  icon?: IconName;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex min-h-44 flex-col items-center justify-center rounded-3xl bg-card-soft px-6 py-8 text-center">
      <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-3xl bg-card-strong text-muted">
        <Icon name={icon} size={20} />
      </span>
      <h3 className="text-sm font-medium text-body">{title}</h3>
      <p className="mt-1 max-w-sm text-xs leading-5 text-faint">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

const fieldClass =
  "mt-2 h-12 w-full rounded-2xl border border-line bg-field px-4 text-sm text-ink outline-none transition placeholder:text-faint hover:border-line-strong focus:border-focus focus:ring-2 focus:ring-focus/20";
const selectClass = `${fieldClass} appearance-none pr-9`;

function FieldLabel({
  htmlFor,
  children,
  required = false,
}: {
  htmlFor: string;
  children: React.ReactNode;
  required?: boolean;
}) {
  return (
    <label htmlFor={htmlFor} className="text-xs font-medium text-body">
      {children}
      {required && <span className="ml-1 text-rose-300" aria-hidden="true">*</span>}
    </label>
  );
}

function SelectField({
  id,
  label,
  value,
  onChange,
  options,
  compact = false,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: string[];
  compact?: boolean;
}) {
  return (
    <div className={compact ? "relative min-w-0 flex-1 md:w-40 md:max-w-full md:flex-none" : "relative"}>
      {compact ? (
        <label htmlFor={id} className="sr-only">{label}</label>
      ) : (
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
      )}
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={compact
          ? `h-11 w-full appearance-none rounded-full px-4 text-sm lg:h-10 border border-line bg-field pr-9 text-ink outline-none transition hover:border-line-strong focus:border-focus focus:ring-2 focus:ring-focus/20`
          : selectClass}
      >
        {options.map((option) => (
          <option key={option} value={option} className="bg-surface">
            {option}
          </option>
        ))}
      </select>
      <Icon name="chevron-down" size={15} className={`pointer-events-none absolute right-3 text-faint ${compact ? "top-1/2 -translate-y-1/2" : "bottom-[16.5px]"}`} />
    </div>
  );
}

type UpdateDraft = <K extends keyof EntryDraft>(key: K, value: EntryDraft[K]) => void;

/** 적금 and 계 ask for the same facts by different names; only a 계 pays out a lump sum. */
function SharedAssetFields({ draft, update }: { draft: EntryDraft; update: UpdateDraft }) {
  const gye = isGye(draft);
  const amountField = (id: string, label: string, key: "monthlyContribution" | "payoutAmount") => (
    <div>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="relative"><input id={id} type="number" inputMode="numeric" min="0" step="1" value={draft[key]} onChange={(event) => update(key, event.target.value)} className={`${fieldClass} pr-12 text-right tabular-nums`} placeholder="0" /><span className="pointer-events-none absolute bottom-0 right-4 flex h-12 items-center text-sm text-faint">원</span></div>
    </div>
  );
  return (
    <>
      <div>
        <FieldLabel htmlFor="shared-institution">{gye ? "계주·모임" : "금융 기관"}</FieldLabel>
        <input id="shared-institution" value={draft.institution} onChange={(event) => update("institution", event.target.value)} className={fieldClass} placeholder={gye ? "예: 큰이모, 대학 동기" : "예: 저축 은행"} />
      </div>
      {amountField("shared-monthly", "월 납입액", "monthlyContribution")}
      <div>
        <FieldLabel htmlFor="shared-maturity">{gye ? "곗돈 받는 날" : "만기일"}</FieldLabel>
        <input id="shared-maturity" type="date" value={draft.maturityDate} onChange={(event) => update("maturityDate", event.target.value)} className={fieldClass} />
      </div>
      {gye && amountField("shared-payout", "받을 곗돈", "payoutAmount")}
    </>
  );
}

function EntryModal({
  open,
  initial,
  editingId,
  shared,
  workItems,
  saving,
  error,
  onClose,
  onSave,
}: {
  open: boolean;
  initial: EntryDraft;
  editingId?: string | null;
  shared: boolean;
  workItems: WorkItem[];
  saving: boolean;
  error: string;
  onClose: () => void;
  onSave: (draft: EntryDraft) => void;
}) {
  const [draft, setDraft] = useState<EntryDraft>(initial);
  const [validationError, setValidationError] = useState("");
  const dialogRef = useDialogFocus(open, onClose);

  useEffect(() => {
    if (!open) return;
    /* eslint-disable react-hooks/set-state-in-effect -- reset dialog-local state when a new record is opened */
    setDraft(initial);
    setValidationError("");
    /* eslint-enable react-hooks/set-state-in-effect */
    // onClose is deliberately not a dependency: the parent passes a new arrow on
    // every render, and re-running this would throw away what the user typed.
  }, [initial, open]);

  if (!open) return null;

  const update: UpdateDraft = (key, value) => {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setValidationError("");
  };

  const handleKindChange = ({ kind, assetType }: EntryOption) => {
    setDraft((previous) => ({
      ...previous,
      kind,
      assetType: assetType ?? previous.assetType,
      title: previous.title === entryLabels[previous.kind] ? "" : previous.title,
      category: kind === "expense" ? previous.category || expenseCategories[0] : previous.category,
    }));
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    const amount = draftAmount(draft);
    if (!draft.title.trim()) {
      setValidationError("내역 이름을 입력해주세요.");
      return;
    }
    if (!draft.date) {
      setValidationError("날짜를 선택해주세요.");
      return;
    }
    if (!Number.isFinite(amount) || amount < 0 || (amount === 0 && draft.kind !== "savings") || amount > 1_000_000_000_000) {
      setValidationError(
        draft.kind === "stock-order"
          ? "수량과 주문 단가를 0보다 크게 입력해주세요."
          : draft.kind === "savings" ? "금액을 0 이상으로 입력해주세요." : "금액을 0보다 크게 입력해주세요.",
      );
      return;
    }
    if (draft.kind === "stock-order" && !draft.ticker.trim()) {
      setValidationError("종목 코드를 입력해주세요.");
      return;
    }
    onSave(draft);
  };

  const isEditing = Boolean(editingId);
  const options = shared ? sharedEntryOptions : initial.kind === "stock-order" ? [...personalEntryOptions, entryOption("stock-order")] : personalEntryOptions;
  const sharedAsset = shared && draft.kind === "savings";
  const stockTotal = Number(draft.quantity) * Number(draft.unitPrice);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-scrim p-0 backdrop-blur-sm sm:items-center sm:p-6">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="entry-dialog-title"
        className="flex max-h-[94vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-[32px] bg-surface shadow-2xl shadow-black/25 sm:max-h-[90vh] sm:rounded-[32px]"
      >
        <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-5 sm:px-7">
          <div>
            {shared && <p className="mb-2 inline-flex rounded-full bg-hero px-3 py-1 text-xs font-bold text-hero-ink">공동가계부에 기록</p>}
            <h2 id="entry-dialog-title" className="text-xl font-extrabold text-ink">
              {isEditing ? "내역 수정" : "새 내역 추가"}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="내역 추가 닫기"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full p-2 text-muted transition hover:bg-card-strong hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-focus lg:h-10 lg:w-10"
          >
            <Icon name="close" size={20} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto px-5 py-5 sm:px-7 sm:py-6"><fieldset disabled={saving} className="min-w-0">
          <fieldset>
            <legend className="text-xs font-medium text-body">기록 유형</legend>
            <div className="mt-3 flex flex-wrap gap-2">
              {options.map((option) => {
                const { kind, label, icon, assetType } = option;
                const selected = draft.kind === kind && (!assetType || isGye(draft) === isGye({ assetType }));
                return (
                  <button
                    key={label}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => handleKindChange(option)}
                    className={`inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 text-sm transition focus:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
                      selected ? "bg-primary font-bold text-primary-ink" : "bg-card-strong text-muted hover:text-ink"
                    }`}
                  >
                    <Icon name={icon} size={16} className="max-[359px]:hidden" />
                    {label}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <FieldLabel htmlFor="entry-title" required>내역 이름</FieldLabel>
              <input
                id="entry-title"
                value={draft.title}
                onChange={(event) => update("title", event.target.value)}
                className={fieldClass}
                aria-invalid={Boolean(validationError)}
                aria-describedby={validationError ? "entry-validation-error" : undefined}
                placeholder={
                  draft.kind === "expense"
                    ? "예: 점심 식사"
                    : draft.kind === "income"
                    ? "예: 용돈"
                    : draft.kind === "salary"
                      ? "예: 월급"
                      : draft.kind === "side-income"
                        ? "예: 프로젝트 정산"
                        : draft.kind === "savings"
                          ? shared ? (isGye(draft) ? "예: 가족 계" : "예: 전세 보증금 적금") : "예: 정기예금"
                          : "예: ETF 매수"
                }
              />
            </div>

            {draft.kind !== "stock-order" ? (
              <div>
                <FieldLabel htmlFor="entry-amount" required>
                  {sharedAsset ? (isGye(draft) ? "지금까지 낸 금액" : "지금까지 모은 금액") : draft.kind === "salary" ? "순수령액" : draft.kind === "savings" ? "원금·예치 금액" : "금액"}
                </FieldLabel>
                <div className="relative">
                  <input
                    id="entry-amount"
                    type="number"
                    inputMode="numeric"
                    min="0"
                    step="1"
                    value={draft.kind === "salary" ? draft.netAmount : draft.amount}
                    onChange={(event) => update(draft.kind === "salary" ? "netAmount" : "amount", event.target.value)}
                    className={`${fieldClass} pr-12 text-right tabular-nums`}
                    placeholder="0"
                    aria-invalid={Boolean(validationError)}
                    aria-describedby={validationError ? "entry-validation-error" : undefined}
                  />
                  <span className="pointer-events-none absolute bottom-0 right-4 flex h-12 items-center text-sm text-faint">원</span>
                </div>
              </div>
            ) : (
              <div>
                <p className="text-xs font-medium text-body">주문 금액</p>
                <div className="mt-2 flex h-11 items-center justify-end rounded-2xl border border-line bg-field px-3.5 text-sm font-semibold tabular-nums text-violet-200">
                  {stockTotal > 0 ? currency(stockTotal, draft.currency) : "수량 × 주문 단가"}
                </div>
              </div>
            )}
            <div>
              <FieldLabel htmlFor="entry-date" required>{sharedAsset ? "시작일" : draft.kind === "salary" ? "지급일" : draft.kind === "side-income" ? "발생일" : "날짜"}</FieldLabel>
              <input id="entry-date" type="date" value={draft.kind === "salary" ? draft.paymentDate : draft.date} onChange={(event) => { const value = event.target.value; setDraft((previous) => ({ ...previous, date: value, paymentDate: value })); }} className={fieldClass} aria-invalid={Boolean(validationError)} aria-describedby={validationError ? "entry-validation-error" : undefined} />
            </div>

            {draft.kind === "expense" && (
              <>
                <SelectField id="entry-category" label="카테고리" value={draft.category} onChange={(value) => update("category", value)} options={expenseCategories} />
                <div>
                  <FieldLabel htmlFor="entry-account">결제 수단</FieldLabel>
                  <input id="entry-account" value={draft.account} onChange={(event) => update("account", event.target.value)} className={fieldClass} placeholder="예: 생활비 카드" />
                </div>
                <div className="sm:col-span-2">
                  <FieldLabel htmlFor="entry-source">상점·출처</FieldLabel>
                  <input id="entry-source" value={draft.source} onChange={(event) => update("source", event.target.value)} className={fieldClass} placeholder="예: 동네 마트, 자동이체" />
                </div>
              </>
            )}

            {draft.kind === "income" && (
              <>
                <div>
                  <FieldLabel htmlFor="income-source">수입원</FieldLabel>
                  <input id="income-source" value={draft.source} onChange={(event) => update("source", event.target.value)} className={fieldClass} placeholder="예: 용돈, 환급" />
                </div>
                <div>
                  <FieldLabel htmlFor="income-account">입금 계좌</FieldLabel>
                  <input id="income-account" value={draft.account} onChange={(event) => update("account", event.target.value)} className={fieldClass} placeholder="예: 주거래 통장" />
                </div>
              </>
            )}

            {draft.kind === "salary" && (
              <>
                <div>
                  <FieldLabel htmlFor="salary-pay-month" required>귀속 월</FieldLabel>
                  <input id="salary-pay-month" type="month" value={draft.payMonth} onChange={(event) => update("payMonth", event.target.value)} className={fieldClass} aria-invalid={Boolean(validationError)} aria-describedby={validationError ? "entry-validation-error" : undefined} />
                </div>
                <div>
                  <FieldLabel htmlFor="salary-source">급여 출처</FieldLabel>
                  <input id="salary-source" value={draft.source} onChange={(event) => update("source", event.target.value)} className={fieldClass} placeholder="예: 회사 급여" />
                </div>
                <div>
                  <FieldLabel htmlFor="salary-account">입금 계좌</FieldLabel>
                  <input id="salary-account" value={draft.account} onChange={(event) => update("account", event.target.value)} className={fieldClass} placeholder="예: 주거래 통장" />
                </div>
              </>
            )}

            {draft.kind === "side-income" && (
              <>
                <div>
                  <FieldLabel htmlFor="side-occurrence-month" required>발생 월</FieldLabel>
                  <input id="side-occurrence-month" type="month" value={draft.payMonth} onChange={(event) => update("payMonth", event.target.value)} className={fieldClass} aria-invalid={Boolean(validationError)} aria-describedby={validationError ? "entry-validation-error" : undefined} />
                </div>
                <div>
                  <FieldLabel htmlFor="side-count">건수</FieldLabel>
                  <input id="side-count" type="number" min="1" step="1" value={draft.count} onChange={(event) => update("count", event.target.value)} className={`${fieldClass} text-right tabular-nums`} placeholder="1" />
                </div>
                <div>
                  <FieldLabel htmlFor="side-source">수입원 이름</FieldLabel>
                  <input id="side-source" value={draft.source} onChange={(event) => update("source", event.target.value)} className={fieldClass} placeholder="예: 프리랜스, 환급" />
                </div>
                <div>
                  <FieldLabel htmlFor="side-account">입금 계좌</FieldLabel>
                  <input id="side-account" value={draft.account} onChange={(event) => update("account", event.target.value)} className={fieldClass} placeholder="예: 주거래 통장" />
                </div>
                <div className="sm:col-span-2">
                  <FieldLabel htmlFor="side-work-item">연결 작업 (선택)</FieldLabel>
                  <div className="relative">
                    <select id="side-work-item" value={draft.workItemId} onChange={(event) => update("workItemId", event.target.value)} className={selectClass}>
                      <option value="" className="bg-surface">연결하지 않음</option>
                      {workItems.filter((item) => item.status !== "cancelled").map((item) => <option key={item.id} value={item.id} className="bg-surface">{item.title}</option>)}
                    </select>
                    <Icon name="chevron-down" size={15} className="pointer-events-none absolute bottom-[16.5px] right-3 text-faint" />
                  </div>
                </div>
              </>
            )}

            {sharedAsset && <SharedAssetFields draft={draft} update={update} />}

            {draft.kind === "savings" && !shared && (
              <>
                <SelectField id="savings-asset-type" label="자산 유형" value={draft.assetType === "savings" ? "적금" : "예금"} onChange={(value) => update("assetType", value === "적금" ? "savings" : "deposit")} options={["예금", "적금"]} />
                <div>
                  <FieldLabel htmlFor="savings-institution">금융 기관</FieldLabel>
                  <input id="savings-institution" value={draft.institution} onChange={(event) => update("institution", event.target.value)} className={fieldClass} placeholder="예: 저축 은행" />
                </div>
                <div>
                  <FieldLabel htmlFor="savings-maturity">만기일</FieldLabel>
                  <input id="savings-maturity" type="date" value={draft.maturityDate} onChange={(event) => update("maturityDate", event.target.value)} className={fieldClass} />
                </div>
                <div>
                  <FieldLabel htmlFor="savings-monthly">월 납입액</FieldLabel>
                  <div className="relative"><input id="savings-monthly" type="number" min="0" step="1" value={draft.monthlyContribution} onChange={(event) => update("monthlyContribution", event.target.value)} className={`${fieldClass} pr-12 text-right tabular-nums`} placeholder="0" /><span className="pointer-events-none absolute bottom-0 right-4 flex h-12 items-center text-sm text-faint">원</span></div>
                </div>
                <div>
                  <FieldLabel htmlFor="savings-balance">현재 잔액</FieldLabel>
                  <div className="relative"><input id="savings-balance" type="number" min="0" step="1" value={draft.balance} onChange={(event) => update("balance", event.target.value)} className={`${fieldClass} pr-12 text-right tabular-nums`} placeholder="예치 금액과 같으면 비워두세요" /><span className="pointer-events-none absolute bottom-0 right-4 flex h-12 items-center text-sm text-faint">원</span></div>
                </div>
              </>
            )}

            {draft.kind === "savings" && (
              <SelectField id="savings-status" label="상태" value={assetStatusLabels[savingsStatusOptions.includes(draft.status) ? draft.status : "active"]} onChange={(value) => update("status", savingsStatusOptions.find((status) => assetStatusLabels[status] === value) || "active")} options={savingsStatusOptions.map((status) => assetStatusLabels[status])} />
            )}

            {draft.kind === "stock-order" && (
              <>
                <div className="sm:col-span-2"><SelectField id="stock-currency" label="통화" value={draft.currency} onChange={value => update("currency", value)} options={[...new Set([draft.currency, "KRW", "USD", "EUR", "JPY"])]} /></div>
                <div>
                  <FieldLabel htmlFor="stock-institution">증권사</FieldLabel>
                  <input id="stock-institution" value={draft.institution} onChange={(event) => update("institution", event.target.value)} className={fieldClass} placeholder="예: 증권사" />
                </div>
                <div>
                  <FieldLabel htmlFor="stock-ticker" required>종목 코드</FieldLabel>
                  <input id="stock-ticker" value={draft.ticker} onChange={(event) => update("ticker", event.target.value)} className={`${fieldClass} uppercase`} placeholder="예: ETF" />
                </div>
                <div>
                  <FieldLabel htmlFor="stock-quantity" required>수량</FieldLabel>
                  <input id="stock-quantity" type="number" min="0" step="1" value={draft.quantity} onChange={(event) => update("quantity", event.target.value)} className={`${fieldClass} text-right tabular-nums`} placeholder="0" />
                </div>
                <div>
                  <FieldLabel htmlFor="stock-unit-price" required>주문 단가 ({draft.currency})</FieldLabel>
                  <div className="relative">
                    <input id="stock-unit-price" type="number" min="0" step="any" value={draft.unitPrice} onChange={(event) => update("unitPrice", event.target.value)} className={`${fieldClass} pr-12 text-right tabular-nums`} placeholder="0" />
                    <span className="pointer-events-none absolute bottom-0 right-4 flex h-12 items-center text-sm text-faint">{draft.currency === "KRW" ? "원" : draft.currency}</span>
                  </div>
                </div>
                <div>
                  <FieldLabel htmlFor="stock-principal">주문 후 원금·잔액</FieldLabel>
                  <div className="relative"><input id="stock-principal" type="number" min="0" step="1" value={draft.principalOrBalance} onChange={(event) => update("principalOrBalance", event.target.value)} className={`${fieldClass} pr-12 text-right tabular-nums`} placeholder="선택 입력" /><span className="pointer-events-none absolute bottom-0 right-4 flex h-12 items-center text-sm text-faint">{draft.currency === "KRW" ? "원" : draft.currency}</span></div>
                </div>
                <fieldset className="sm:col-span-2">
                  <legend className="text-xs font-medium text-body">주문 구분</legend>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {(["buy", "sell"] as const).map((side) => (
                      <label key={side} className={`flex cursor-pointer items-center gap-2 rounded-2xl border px-3.5 py-3 text-sm transition ${draft.side === side ? "border-violet-400/50 bg-violet-500/10 text-violet-100" : "border-line text-muted hover:border-line-strong"}`}>
                        <input type="radio" name="stock-side" value={side} checked={draft.side === side} onChange={() => update("side", side)} className="accent-violet-400" />
                        {side === "buy" ? "매수" : "매도"}
                      </label>
                    ))}
                  </div>
                </fieldset>
              </>
            )}

            <div className="sm:col-span-2">
              <FieldLabel htmlFor="entry-note">메모</FieldLabel>
              <textarea id="entry-note" rows={3} value={draft.note} onChange={(event) => update("note", event.target.value)} className={`${fieldClass} h-auto resize-none py-3`} placeholder="필요한 내용을 간단히 남겨보세요." />
            </div>
          </div>

          {validationError && (
            <p id="entry-validation-error" role="alert" className="mt-4 flex items-center gap-2 rounded-2xl bg-rose-400/20 px-3 py-2.5 text-xs text-rose-200">
              <Icon name="info" size={15} />
              {validationError}
            </p>
          )}

          <FormError message={error} />
          <div className="mt-6 flex flex-col-reverse gap-2 border-t border-line pt-5 sm:flex-row sm:justify-end">
            <button type="button" onClick={onClose} className="h-11 rounded-full px-5 text-sm font-medium text-muted transition hover:bg-card-strong hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">취소</button>
            <button type="submit" disabled={saving} className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-primary px-6 text-sm font-semibold text-primary-ink transition hover:bg-primary-strong disabled:cursor-wait disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">
              {saving && <Icon name="refresh" size={16} className="animate-spin" />}
              {saving ? "저장 중…" : isEditing ? "변경 저장" : "내역 저장"}
            </button>
          </div>
        </fieldset></form>
      </div>
    </div>
  );
}

function DetailModal({
  record,
  shared,
  onClose,
  onEdit,
  onDelete,
  saving,
  error,
  onPay,
  onUnpay,
}: {
  record: FinanceRecord | null;
  shared: boolean;
  saving: boolean;
  error: string;
  onPay: (record: FinanceRecord, date: string) => void;
  onUnpay: (record: FinanceRecord, date: string) => void;
  onClose: () => void;
  onEdit: (record: FinanceRecord) => void;
  onDelete: (record: FinanceRecord) => void;
}) {
  const dialogRef = useDialogFocus(Boolean(record), onClose);

  const [payDate, setPayDate] = useState(currentDate);

  if (!record) return null;
  const gye = isGye(record);
  const sharedAsset = shared && record.kind === "savings";
  const detailRows = [
    ["기록 유형", recordLabel(record, shared)],
    [sharedAsset ? "시작일" : "날짜", dateText(record.date)],
    record.category ? ["카테고리", record.category] : null,
    record.source ? ["출처", record.source] : null,
    record.institution ? [gye ? "계주·모임" : "기관", record.institution] : null,
    record.account && !sharedAsset ? (incomeKinds.includes(record.kind) ? ["입금일", dateText(record.account)] : ["계좌·수단", record.account]) : null,
    sharedAsset && record.monthlyContribution ? ["월 납입액", currency(record.monthlyContribution)] : null,
    record.payoutAmount ? ["받을 곗돈", currency(record.payoutAmount)] : null,
    record.maturityDate ? [gye ? "곗돈 받는 날" : "만기일", dateText(record.maturityDate)] : null,
    record.ticker ? ["종목 코드", record.ticker] : null,
    record.quantity ? ["수량", `${record.quantity.toLocaleString("ko-KR")}주`] : null,
    record.unitPrice ? ["주문 단가", currency(record.unitPrice, record.currency)] : null,
    record.side ? ["주문 구분", record.side === "buy" ? "매수" : "매도"] : null,
    record.kind !== "stock-order" && record.status && assetStatusLabels[record.status as AssetStatus]
      ? ["상태", assetStatusLabels[record.status as AssetStatus]]
      : null,
    record.recordedBy ? ["기록한 사람", record.recordedBy] : null,
  ].filter(Boolean) as string[][];

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-scrim p-0 backdrop-blur-sm sm:items-center sm:p-6">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="detail-dialog-title" className="w-full max-w-lg overflow-hidden rounded-t-[32px] bg-surface shadow-2xl shadow-black/25 sm:rounded-[32px]">
        <div className="flex items-start justify-between border-b border-line px-5 py-5 sm:px-7">
          <div className="min-w-0">
            <KindBadge record={record} shared={shared} />
            <h2 id="detail-dialog-title" className="mt-3 truncate text-xl font-semibold text-ink">{record.title}</h2>
            <p className={`mt-2 text-2xl font-semibold tabular-nums ${record.kind === "expense" ? "text-rose-200" : "text-emerald-200"}`}>
              {record.kind === "expense" ? "−" : record.kind === "stock-order" && record.side === "sell" ? "+" : "+"}{currency(record.amount, record.currency)}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="상세 닫기" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full p-2 text-muted transition hover:bg-card-strong hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-focus lg:h-10 lg:w-10"><Icon name="close" size={20} /></button>
        </div>
        <div className="px-5 py-5 sm:px-7">
          <dl className="divide-y divide-line rounded-3xl bg-card-soft px-4">
            {detailRows.map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-4 py-3 text-sm">
                <dt className="text-faint">{label}</dt>
                <dd className="text-right text-body">{value}</dd>
              </div>
            ))}
          </dl>
          {sharedAsset && gye && (
            <section aria-label="저축 내역" className="mt-4">
              <h3 className="text-sm font-bold text-ink">저축 내역</h3>
              {record.payments?.length ? (
                <ul className="mt-2 max-h-40 divide-y divide-line overflow-y-auto rounded-3xl bg-card-soft px-4">
                  {[...record.payments].reverse().map((payment) => (
                    <li key={payment.date} className="flex items-center justify-between gap-3 text-sm">
                      <span className="text-faint">{dateText(payment.date)}</span>
                      <span className="ml-auto tabular-nums text-body">{currency(payment.amount)}</span>
                      <button type="button" disabled={saving} onClick={() => onUnpay(record, payment.date)} aria-label={`${dateText(payment.date)} 납입 취소`} className="h-11 rounded-full px-2 text-xs text-muted hover:text-ink disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">취소</button>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-1 text-sm text-faint">아직 기록한 납입이 없습니다.</p>}
              {record.status !== "closed" && (record.monthlyContribution ? (
                <div className="mt-2">
                  <FieldLabel htmlFor="gye-pay-date">납입일</FieldLabel>
                  <input id="gye-pay-date" type="date" value={payDate} max={currentDate()} onChange={(event) => setPayDate(event.target.value)} className={fieldClass} />
                  <button type="button" disabled={saving || !payDate || payDate > currentDate() || paidInMonth(record.payments, payDate)} onClick={() => onPay(record, payDate)} className="mt-2 h-11 w-full rounded-full bg-primary text-sm font-semibold text-primary-ink hover:bg-primary-strong disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">
                    {paidInMonth(record.payments, payDate) ? "이 달은 납입 완료" : `${currency(record.monthlyContribution)} 납입 기록`}
                  </button>
                </div>
              ) : <p className="mt-2 text-sm text-faint">수정에서 월 납입액을 적으면 납입을 기록할 수 있습니다.</p>)}
              <FormError message={error} />
            </section>
          )}
          {record.note && <p className="mt-4 rounded-3xl bg-card px-4 py-3 text-sm leading-6 text-muted">{record.note}</p>}
          <div className="mt-5 flex gap-2">
            <button type="button" onClick={() => onDelete(record)} className="inline-flex h-11 items-center gap-2 rounded-full bg-rose-400/20 px-4 text-sm font-medium text-rose-200 transition hover:bg-rose-400/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"><Icon name="trash" size={16} /> 삭제</button>
            <button type="button" onClick={() => onEdit(record)} className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-full bg-card-strong px-4 text-sm font-medium text-ink transition hover:bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"><Icon name="edit" size={16} /> 수정</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function DeleteDialog({
  record,
  shared,
  saving,
  error,
  onClose,
  onConfirm,
}: {
  record: FinanceRecord | null;
  shared: boolean;
  saving: boolean;
  error: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const dialogRef = useDialogFocus(Boolean(record), onClose);
  if (!record) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-5 backdrop-blur-sm">
      <div ref={dialogRef} role="alertdialog" aria-modal="true" aria-labelledby="delete-title" aria-describedby="delete-copy" className="w-full max-w-sm rounded-[32px] bg-surface p-6 shadow-2xl shadow-black/25">
        <span className="flex h-11 w-11 items-center justify-center rounded-3xl bg-rose-400/25 text-rose-200"><Icon name="trash" size={20} /></span>
        <h2 id="delete-title" className="mt-5 text-lg font-semibold text-ink">내역을 삭제할까요?</h2>
        <p id="delete-copy" className="mt-2 text-sm leading-6 text-muted"><span className="font-medium text-body">{record.title}</span> 내역을 삭제하면 {shared && "함께 쓰는 사람에게서도 사라지고 "}다시 복구할 수 없습니다.</p>
        <FormError message={error} />
        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={onClose} disabled={saving} className="h-11 rounded-full px-4 text-sm font-medium text-muted transition hover:bg-card-strong hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">취소</button>
          <button type="button" onClick={onConfirm} disabled={saving} className="h-11 rounded-full bg-rose-500 px-5 text-sm font-semibold text-rose-950 transition hover:bg-rose-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">삭제하기</button>
        </div>
      </div>
    </div>
  );
}

type ImportPreview = XlsxImportPreview & {
  fileName: string;
};

/** Mounted only while open, so each import starts from a clean wizard. */
function ImportModal({
  importing,
  onClose,
  onImport,
  existingFingerprints = [],
}: {
  importing: boolean;
  onClose: () => void;
  onImport: (file: File) => Promise<string | null>;
  existingFingerprints?: string[];
}) {
  const [stage, setStage] = useState<"select" | "preview">("select");
  // The file input only exists in the select stage, so its ref is null by the
  // time the user confirms; the chosen file has to outlive that element.
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const [parsing, setParsing] = useState(false);
  const pickRef = useRef(0);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useDialogFocus(true, onClose);

  useEffect(() => {
    // The confirm button held focus until it was disabled for the save; once a
    // failure re-enables it, hand focus back rather than leaving it on <body>.
    if (error && !importing) confirmRef.current?.focus();
  }, [error, importing]);
  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0];
    // Clear the control so picking the same path again still fires a change.
    event.target.value = "";
    if (!selected) return;
    const isSupported = /\.xlsx$/i.test(selected.name);
    if (!isSupported) {
      // Discard a parse still running: its result must not replace this notice.
      pickRef.current += 1;
      setError("현재는 XLSX 파일만 선택할 수 있습니다.");
      return;
    }
    setError("");
    // A slow parse must not overwrite a file the user picked after it.
    const pick = pickRef.current + 1;
    pickRef.current = pick;
    setParsing(true);
    try {
      const parsed = await previewXlsxImport(selected, { existingFingerprints, maxWarnings: Infinity });
      if (pick !== pickRef.current) return;
      setFile(selected);
      setPreview({ ...parsed, fileName: selected.name });
      setError("");
      setStage("preview");
    } catch (reason: unknown) {
      if (pick !== pickRef.current) return;
      setError(reason instanceof Error ? reason.message : "엑셀 파일을 읽지 못했습니다.");
    } finally {
      // Unconditional: this call is the only one that raised the flag.
      setParsing(false);
    }
  };

  const handleConfirm = async () => {
    if (!file || !preview) return;
    setError("");
    const message = await onImport(file);
    if (message) setError(message);
  };

  const backToSelect = () => {
    pickRef.current += 1;
    setStage("select");
    setFile(null);
    setPreview(null);
    setConfirmed(false);
    setError("");
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-scrim p-0 backdrop-blur-sm sm:items-center sm:p-6">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="import-dialog-title" className="max-h-[94dvh] w-full max-w-xl overflow-y-auto rounded-t-[32px] bg-surface shadow-2xl shadow-black/25 sm:rounded-[32px]">
        <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-5 sm:px-7">
          <div>
            <h2 id="import-dialog-title" className="mt-1 text-xl font-semibold tracking-tight text-ink">엑셀 내역 불러오기</h2>
            <p className="mt-1 text-xs text-faint">파일은 이 기기에서 미리보기한 뒤 확인 후 저장합니다.</p>
          </div>
          <button type="button" onClick={onClose} disabled={importing} aria-label="가져오기 닫기" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full p-2 text-muted transition hover:bg-card-strong hover:text-ink disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus lg:h-10 lg:w-10"><Icon name="close" size={20} /></button>
        </div>

        <div className="px-5 py-5 sm:px-7 sm:py-6">
          <div className="mb-6 flex items-center gap-2 text-xs font-medium">
            <span className={`flex items-center gap-2 ${stage === "select" ? "text-sky-200" : "text-emerald-200"}`}><span className="flex h-6 w-6 items-center justify-center rounded-full bg-sky-500/15">1</span> 파일 선택</span>
            <span className="h-px w-8 bg-card-strong" />
            <span className={`flex items-center gap-2 ${stage === "preview" ? "text-sky-200" : "text-faint"}`}><span className="flex h-6 w-6 items-center justify-center rounded-full bg-card-strong">2</span> 미리보기 확인</span>
          </div>

          {stage === "select" && (
            <div>
              <input id="workbook-file" type="file" accept=".xlsx" disabled={parsing} onChange={handleFile} className="sr-only" />
              <label htmlFor="workbook-file" className="group flex cursor-pointer flex-col items-center justify-center rounded-3xl border border-dashed border-sky-400/30 bg-sky-500/[0.04] px-6 py-10 text-center transition hover:border-sky-300/60 hover:bg-sky-500/[0.08] focus-within:ring-2 focus-within:ring-sky-300">
                <span className="flex h-12 w-12 items-center justify-center rounded-3xl bg-sky-400/25 text-sky-200"><Icon name="upload" size={22} /></span>
                <span className="mt-4 text-sm font-medium text-body">엑셀 파일을 선택하세요</span>
              <span className="mt-1 text-xs text-faint">{parsing ? "파일을 읽는 중입니다…" : ".xlsx 지원 · 저장 전에 시트와 행을 미리 확인합니다"}</span>
              </label>
              {error && <p role="alert" className="mt-3 text-xs text-rose-200">{error}</p>}
              <p className="mt-4 flex items-start gap-2 rounded-2xl bg-card px-3 py-3 text-xs leading-5 text-faint"><Icon name="info" size={15} className="mt-0.5 text-muted" />개인정보가 포함된 파일은 필요한 범위만 선택하고, 저장 전 인식 결과를 확인하세요.</p>
            </div>
          )}

          {stage === "preview" && preview && (
            <div>
              <div className="flex items-center gap-3 soft-card px-4 py-3">
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-emerald-400/25 text-emerald-200"><Icon name="file" size={17} /></span>
                <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium text-body">{preview.fileName}</p><p className="mt-0.5 text-xs text-faint">파일 선택 완료 · 로컬 미리보기</p></div>
                <button type="button" onClick={backToSelect} disabled={importing} className="-mr-2 inline-flex min-h-11 items-center rounded-full px-2 text-sm text-sky-200 underline-offset-2 hover:underline disabled:opacity-40 disabled:no-underline focus:outline-none focus-visible:ring-2 focus-visible:ring-focus lg:mr-0 lg:min-h-0 lg:px-0">변경</button>
              </div>
              <div className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[["인식 행", `${preview.records.length}건`], ["인식 시트", `${preview.sheetNames.length - preview.counts.skippedSheets}개`], ["제외 행", `${preview.counts.skippedRows}건`], ["제외 시트", `${preview.counts.skippedSheets}개`], ["중복 의심", `${preview.counts.duplicates}건`]].map(([label, value]) => <div key={label} className="rounded-3xl bg-card-soft px-3 py-3"><p className="text-xs text-faint">{label}</p><p className="mt-1 text-base font-semibold text-ink">{value}</p></div>)}
              </div>
              <div className="mt-4 rounded-3xl border border-line p-4">
                <p className="text-xs font-medium text-body">유형별 저장 대상</p>
                <p className="mt-2 text-xs leading-6 text-muted">수입·지출 {preview.counts.transactions}건 · 예금·적금 {preview.counts.savingsAccounts}건 · 주식 {preview.counts.stockOrders}건 · 작업 {preview.counts.workItems}건</p>
                <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-xs"><caption className="py-2 text-left text-faint">저장 대상 앞 10건</caption><thead><tr><th className="py-2">시트·행</th><th>내역</th><th className="text-right">금액</th></tr></thead><tbody>{preview.records.slice(0, 10).map(record => {
                  const item = record.entity;
                  const title = "type" in item ? item.memo : "accountName" in item ? item.accountName : "ticker" in item ? item.name || item.ticker : "title" in item ? item.title : item.name;
                  const amount = "amount" in item ? item.amount : "totalAmount" in item ? item.totalAmount : "balance" in item ? item.balance ?? item.principal : undefined;
                  return <tr key={record.fingerprint} className="border-t border-line"><td className="py-2 pr-2">{record.sheet} · {record.row}행</td><td className="break-all py-2 pr-2">{title}</td><td className="py-2 text-right tabular-nums">{amount === undefined ? "—" : currency(amount, "currency" in item ? item.currency : undefined)}</td></tr>;
                })}</tbody></table></div>
                {(preview.warnings.length > 0 || preview.skippedSheets.length > 0) && <details className="mt-4"><summary className="min-h-11 cursor-pointer py-3 text-sm text-amber-200">경고 {preview.counts.warnings}건 · 제외 시트 {preview.counts.skippedSheets}개 확인</summary><ul className="max-h-48 space-y-2 overflow-y-auto text-xs leading-5 text-body">{[...preview.skippedSheets, ...preview.warnings].map((warning, index) => <li key={index}>{warning.sheet}{warning.row ? ` · ${warning.row}행` : ""}: {warning.message}</li>)}</ul></details>}
              </div>
              <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-3xl bg-amber-400/20 px-4 py-3.5">
                <input type="checkbox" checked={confirmed} disabled={importing} onChange={(event) => setConfirmed(event.target.checked)} className="mt-0.5 h-4 w-4 rounded border-line-strong bg-surface accent-emerald-400" />
                <span className="text-xs leading-5 text-amber-100/80">미리보기 결과를 확인했으며, 인식된 내역을 저장하겠습니다. 중복·건너뛸 행은 저장 대상에서 제외됩니다.</span>
              </label>
              {error && <p role="alert" className="mt-3 text-xs text-rose-200">{error}</p>}
              {importing && <p className="mt-3 text-xs text-faint">저장 중입니다. 완료된 뒤에 닫을 수 있어요.</p>}
              <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <button type="button" onClick={onClose} disabled={importing} className="h-11 rounded-full px-5 text-sm font-medium text-muted transition hover:bg-card-strong hover:text-ink disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">취소</button>
                <button ref={confirmRef} type="button" disabled={!confirmed || !file || importing} onClick={handleConfirm} className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-primary px-6 text-sm font-semibold text-primary-ink transition hover:bg-primary-strong disabled:cursor-not-allowed disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">{importing ? <Icon name="refresh" size={16} className="animate-spin" /> : <Icon name="upload" size={16} />} 확인 후 저장</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const navItems: { key: ViewKey; label: string; icon: IconName; description: string }[] = [
  { key: "overview", label: "한눈에 보기", icon: "home", description: "월간 흐름과 알림" },
  { key: "transactions", label: "수입·지출", icon: "wallet", description: "거래 내역" },
  { key: "assets", label: "자산", icon: "pie-chart", description: "예금과 투자" },
  { key: "tasks", label: "작업 관리", icon: "briefcase", description: "마감일과 진행 상태" },
];
const sharedNavItems = navItems
  .filter((item) => item.key !== "tasks")
  .map((item) => (item.key === "assets" ? { ...item, description: "적금과 계" } : item));

function formatRelativeDue(dateValue: string) {
  return relativeDay(dateValue, currentDate());
}

function MiniBar({ value, max, tone = "emerald" }: { value: number; max: number; tone?: string }) {
  const width = max > 0 ? Math.max(4, Math.min(100, (value / max) * 100)) : 4;
  return (
    <div className="h-2 flex-1 overflow-hidden rounded-full bg-card-strong">
      <div className={`h-full rounded-full ${toneClasses(tone)}`} style={{ width: `${width}%` }} />
    </div>
  );
}

function OverviewPanel({
  records,
  shared,
  tasks,
  month,
  loading,
  onMonthChange,
  onNavigate,
  onAdd,
  onOpenDetail,
}: {
  records: FinanceRecord[];
  shared: boolean;
  tasks: WorkItem[];
  month: string;
  loading: boolean;
  onMonthChange: (month: string) => void;
  onNavigate: (view: ViewKey) => void;
  onAdd: (kind?: EntryKind, assetType?: SavingsAssetType) => void;
  onOpenDetail: (record: FinanceRecord) => void;
}) {
  const sumIncome = (items: FinanceRecord[]) =>
    items.filter((record) => ["salary", "side-income", "income"].includes(record.kind)).reduce((sum, record) => sum + record.amount, 0);
  const sumExpense = (items: FinanceRecord[]) =>
    items.filter((record) => record.kind === "expense").reduce((sum, record) => sum + record.amount, 0);
  const monthRecords = records.filter((record) => record.date.startsWith(month));
  const income = sumIncome(monthRecords);
  const expense = sumExpense(monthRecords);
  const net = income - expense;
  const previousMonth = previousMonthOf(month);
  const previousRecords = records.filter((record) => record.date.startsWith(previousMonth));
  const netChange = net - (sumIncome(previousRecords) - sumExpense(previousRecords));
  const assets = records.filter((record) => record.kind === "savings" && record.status !== "closed");
  const savingsBalance = totalByCurrency(assets).base;
  const categoryTotals = monthRecords.filter((record) => record.kind === "expense").reduce<Record<string, number>>((result, record) => {
    const category = record.category || "기타";
    result[category] = (result[category] || 0) + record.amount;
    return result;
  }, {});
  const categories = Object.entries(categoryTotals).sort(([, left], [, right]) => right - left).slice(0, 5);
  const maxCategory = categories[0]?.[1] ?? 0;
  const maturities = records.filter((record) => record.kind === "savings" && record.maturityDate && record.status !== "closed").sort((left, right) => (left.maturityDate || "").localeCompare(right.maturityDate || "")).slice(0, 3);
  const ongoing = sortTasksByDeadline(tasks.filter(task => taskStatus(task) !== "paid" && taskStatus(task) !== "cancelled")).slice(0, 3);
  const stepClass = "flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/45 transition hover:bg-white/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-hero-ink";
  const flowRow = (label: string, amount: number) => (
    <button type="button" onClick={() => onNavigate("transactions")} className="flex min-h-12 w-full items-center justify-between gap-3 px-4 text-left transition hover:bg-white/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-hero-ink">
      <span className="text-sm"><span className="sr-only">{monthText(month)} </span>{label}</span>
      <span className="flex items-center gap-1 text-base font-extrabold tabular-nums">{currency(amount)}<Icon name="chevron-right" size={15} className="opacity-50" /></span>
    </button>
  );
  const rowClass = "flex w-full items-center gap-3 px-5 py-3 text-left transition hover:bg-card-soft focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus";

  return (
    <div className="space-y-4 lg:space-y-6">
      <div className="grid gap-4 *:min-w-0 lg:grid-cols-2 lg:gap-6">
        <div className="space-y-4">
          <section aria-label="이번 달 요약" className="rounded-[32px] bg-hero p-3 text-hero-ink min-[360px]:p-4 sm:p-6">
            <div className="flex items-center gap-2">
              <button type="button" aria-label="이전 달" onClick={() => onMonthChange(previousMonth)} className={stepClass}><Icon name="chevron-left" size={18} /></button>
              <label className="min-w-0 flex-1"><span className="sr-only">기준 월</span><input type="month" value={month} onChange={(event) => { if (event.target.value) onMonthChange(event.target.value); }} className="h-11 w-full min-w-0 rounded-full bg-white/45 px-2 text-center text-sm font-bold text-hero-ink min-[360px]:px-4 outline-none [color-scheme:light] focus-visible:ring-2 focus-visible:ring-hero-ink" /></label>
              <button type="button" aria-label="다음 달" onClick={() => onMonthChange(nextMonthOf(month))} className={stepClass}><Icon name="chevron-right" size={18} /></button>
            </div>
            <p className="mt-6 px-1 text-sm font-bold opacity-80">{shortMonth(month)}에 {net >= 0 ? "남은 돈" : "더 쓴 돈"}</p>
            <p className={`mt-1 whitespace-nowrap px-1 text-[clamp(1.75rem,9vw,2.75rem)] font-extrabold leading-tight tabular-nums ${loading ? "animate-pulse opacity-40" : ""}`}>{loading ? "…" : currency(Math.abs(net))}</p>
            {!loading && previousRecords.length > 0 && <p className="mt-1 px-1 text-sm opacity-80">지난달보다 {currency(Math.abs(netChange))} {netChange >= 0 ? "더" : "덜"} 남았어요</p>}
            <div className="mt-5 divide-y divide-hero-ink/10 overflow-hidden rounded-3xl bg-white/45">
              {flowRow("수입", income)}
              {flowRow("지출", expense)}
            </div>
          </section>
          <button type="button" onClick={() => onNavigate("assets")} className="soft-card flex w-full items-center gap-3 px-5 py-4 text-left transition hover:bg-surface-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">
            <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${toneClasses("sky", true)}`}><Icon name="pie-chart" size={17} /></span>
            <span className="min-w-0 flex-1"><span className="block break-keep text-sm font-bold leading-snug text-ink">{shared ? "적금·계 합계" : "현재 예금·적금 잔액"}</span><span className="mt-0.5 block text-xs text-faint">종료 제외 {assets.length}개</span></span>
            <span className="shrink-0 text-lg font-extrabold tabular-nums text-ink">{compactCurrency(savingsBalance)}</span>
            <Icon name="chevron-right" size={16} className="shrink-0 text-faint" />
          </button>
        </div>
        <section className="soft-card p-5 sm:p-6">
          <SectionHeading title="어디에 썼나요" />
          {categories.length ? <div className="mt-5 space-y-4">{categories.map(([category, value], index) => <div key={category}><div className="mb-2 flex items-baseline justify-between gap-3 text-sm"><span className="min-w-0 truncate text-body">{category}<span className="ml-2 text-xs tabular-nums text-faint">{expense ? Math.round((value / expense) * 100) : 0}%</span></span><span className="shrink-0 font-bold tabular-nums text-ink">{currency(value)}</span></div><MiniBar value={value} max={maxCategory} tone={["rose", "amber", "sky", "violet", "emerald"][index] || "rose"} /></div>)}</div> : <p className="mt-4 text-sm leading-6 text-faint">{shortMonth(month)}에는 아직 지출 기록이 없어요.</p>}
        </section>
      </div>

      <div className={`grid gap-4 *:min-w-0 lg:gap-6 ${shared ? "" : "lg:grid-cols-2"}`}>
        <section className="soft-card overflow-hidden pb-2">
          <div className="px-5 pb-1 pt-5 sm:px-6"><SectionHeading title={shared ? "다가오는 만기·곗돈" : "다가오는 만기"} /></div>
          {maturities.length ? maturities.map((record) => <button type="button" key={record.id} onClick={() => onOpenDetail(record)} className={`${rowClass} sm:px-6`}><span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${toneClasses("amber", true)}`}><Icon name={recordIcon(record) === "users" ? "users" : "calendar"} size={17} /></span><span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-bold text-ink">{record.title}</span><span className="mt-0.5 block text-xs text-faint">{dateText(record.maturityDate)} · {formatRelativeDue(record.maturityDate || record.date)}</span></span><span className="shrink-0 text-[15px] font-bold tabular-nums text-body">{compactCurrency(record.payoutAmount ?? record.amount)}</span></button>) : <div className="px-5 pb-3 pt-2 sm:px-6"><p className="text-sm leading-6 text-faint">{shared ? "적금 만기일이나 곗돈 받는 날을 적어 두면 여기서 알려드려요." : "예금·적금에 만기일을 적어 두면 여기서 알려드려요."}</p><button type="button" onClick={() => onAdd("savings")} className={`${quietButton} mt-3`}>자산 기록하기</button></div>}
        </section>
        {!shared && <section className="soft-card overflow-hidden pb-2">
          <div className="px-5 pb-1 pt-5 sm:px-6"><SectionHeading title="진행 중인 작업" /></div>
          {ongoing.length ? ongoing.map((task) => <button type="button" key={task.id} onClick={() => onNavigate("tasks")} className={`${rowClass} sm:px-6`}><span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${toneClasses(taskStatus(task) === "in-progress" ? "sky" : "violet", true)}`}><Icon name="briefcase" size={17} /></span><span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-bold text-ink">{task.title}</span><span className="mt-0.5 block truncate text-xs text-faint">{[taskDueDate(task) ? `마감 ${dateText(taskDueDate(task))}` : "마감일 미정", task.amount ? currency(task.amount) : ""].filter(Boolean).join(" · ")}</span></span><StatusBadge status={taskStatus(task)} /></button>) : <p className="px-5 pb-3 pt-2 text-sm leading-6 text-faint sm:px-6">진행 중인 작업이 없어요.</p>}
        </section>}
      </div>
    </div>
  );
}

function TransactionsPanel({
  records,
  shared,
  month,
  setMonth,
  year,
  setYear,
  onAdd,
  onOpenDetail,
}: {
  records: FinanceRecord[];
  shared: boolean;
  month: string;
  setMonth: (value: string) => void;
  year: string;
  setYear: (value: string) => void;
  onAdd: (kind?: EntryKind) => void;
  onOpenDetail: (record: FinanceRecord) => void;
}) {
  const [range, setRange] = useState<"month" | "year">("month");
  const [kind, setKind] = useState<"all" | EntryKind>("all");
  const [source, setSource] = useState("전체 출처");
  const [query, setQuery] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const transactionKinds: EntryKind[] = shared ? ["expense", "income"] : ["expense", "income", "salary", "side-income"];
  const subLabel = (record: FinanceRecord) =>
    [categorySubLabel(entryLabels[record.kind], record.category) || entryLabels[record.kind], record.recordedBy && `${record.recordedBy} 기록`].filter(Boolean).join(" · ");
  /** Where the money came from or went, unless the line already says so. */
  const sourceLabel = (record: FinanceRecord) => {
    const value = record.source || record.account;
    return value && !subLabel(record).split(" · ").includes(value) ? value : "";
  };
  const transactionRecords = records.filter((record) => transactionKinds.includes(record.kind));
  const sourceOptions = ["전체 출처", ...new Set(transactionRecords.map(record => record.source).filter((value): value is string => Boolean(value)))];
  const visible = transactionRecords.filter((record) => {
    if (range === "month" ? !record.date.startsWith(month) : !record.date.startsWith(year)) return false;
    if (kind !== "all" && record.kind !== kind) return false;
    if (source !== "전체 출처" && record.source !== source) return false;
    if (query && ![record.title, record.note, record.category, record.source].filter(Boolean).join(" ").toLowerCase().includes(query.toLowerCase())) return false;
    return true;
  });
  const income = visible.filter((record) => record.kind !== "expense").reduce((sum, record) => sum + record.amount, 0);
  const expense = visible.filter((record) => record.kind === "expense").reduce((sum, record) => sum + record.amount, 0);
  // Records arrive newest first, so each day's rows are already together.
  const days = visible.reduce<{ date: string; items: FinanceRecord[] }[]>((groups, record) => {
    const last = groups.at(-1);
    if (last?.date === record.date) last.items.push(record);
    else groups.push({ date: record.date, items: [record] });
    return groups;
  }, []);
  const activeFilters = Number(kind !== "all") + Number(source !== "전체 출처");
  const segment = (active: boolean) => `min-h-11 rounded-full px-4 text-sm transition focus:outline-none focus-visible:ring-2 focus-visible:ring-focus lg:min-h-10 ${active ? "bg-surface-strong font-bold text-ink shadow-sm" : "text-muted hover:text-ink"}`;
  const periodClass = "h-11 min-w-0 rounded-full border border-line bg-field px-4 text-sm text-body outline-none focus:border-focus focus:ring-2 focus:ring-focus/20 lg:h-10";

  return (
    <div className="space-y-4">
      <section aria-label="조회 조건과 합계" className="soft-card p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-full bg-card-strong p-1" role="group" aria-label="조회 범위">
            <button type="button" onClick={() => setRange("month")} aria-pressed={range === "month"} className={segment(range === "month")}>월별</button>
            <button type="button" onClick={() => setRange("year")} aria-pressed={range === "year"} className={segment(range === "year")}>연간</button>
          </div>
          {range === "month" ? <input aria-label="조회 월" type="month" value={month} onChange={(event) => { if (event.target.value) setMonth(event.target.value); }} className={`${periodClass} flex-1 sm:flex-none`} /> : <select aria-label="조회 연도" value={year} onChange={(event) => setYear(event.target.value)} className={periodClass}><option>{year}</option><option>{String(Number(year) - 1)}</option><option>{String(Number(year) + 1)}</option></select>}
        </div>
        <div className="mt-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-2 px-1">
          <div><p className="text-sm text-muted">{range === "month" ? shortMonth(month) : `${year}년`} 남은 돈</p><p className={`mt-0.5 whitespace-nowrap text-[clamp(1.5rem,7.5vw,1.875rem)] font-extrabold tabular-nums ${income >= expense ? "text-ink" : "text-rose-200"}`}>{income >= expense ? "+" : "−"}{currency(Math.abs(income - expense))}</p></div>
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums"><span className="text-emerald-200">수입 <b className="font-bold">{currency(income)}</b></span><span className="text-rose-200">지출 <b className="font-bold">{currency(expense)}</b></span></p>
        </div>
        <div className="mt-4 flex gap-2">
          <label className="relative min-w-0 flex-1"><span className="sr-only">내역 검색</span><Icon name="search" size={16} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-faint" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="내역, 카테고리, 출처 검색" className="h-11 w-full rounded-full border border-line bg-field pl-10 pr-4 text-sm text-body outline-none placeholder:text-faint focus:border-focus focus:ring-2 focus:ring-focus/20 lg:h-10" /></label>
          <button type="button" aria-expanded={showFilters} aria-controls="transaction-filters" onClick={() => setShowFilters((value) => !value)} className={`${quietButton} shrink-0 md:hidden`}><Icon name="filter" size={15} /> 필터{activeFilters ? ` ${activeFilters}` : ""}</button>
        </div>
        <div id="transaction-filters" className={`mt-2 gap-2 md:flex ${showFilters ? "flex" : "hidden"}`}><SelectField compact id="transaction-kind" label="유형" value={kind === "all" ? "전체 유형" : entryLabels[kind]} onChange={(value) => setKind(value === "전체 유형" ? "all" : (Object.keys(entryLabels) as EntryKind[]).find((entryKind) => entryLabels[entryKind] === value) || "all")} options={["전체 유형", ...transactionKinds.map((entryKind) => entryLabels[entryKind])]} /><SelectField compact id="transaction-source" label="출처" value={source} onChange={setSource} options={sourceOptions} /></div>
      </section>
      <section aria-label="내역" className="soft-card overflow-hidden py-2">
        {days.map(({ date, items }) => <div key={date}>
          <p className="px-5 pb-1 pt-4 text-xs font-bold text-faint sm:px-6">{dayText(date)}</p>
          {items.map((record) => <button type="button" key={record.id} onClick={() => onOpenDetail(record)} className="flex w-full items-center gap-3 px-5 py-3 text-left transition hover:bg-card-soft focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus sm:px-6"><span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${toneClasses(entryTones[record.kind], true)}`}><Icon name={entryIcons[record.kind]} size={17} /></span><span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-bold text-ink">{record.title}</span><span className="mt-0.5 block truncate text-xs text-faint">{subLabel(record)}{sourceLabel(record) && <span className="hidden md:inline"> · {sourceLabel(record)}</span>}</span></span><span className={`shrink-0 text-[15px] font-extrabold tabular-nums ${record.kind === "expense" ? "text-rose-200" : "text-emerald-200"}`}>{record.kind === "expense" ? "−" : "+"}{currency(record.amount)}</span></button>)}
        </div>)}
        {!visible.length && <div className="p-3 sm:p-4"><EmptyState icon="search" title="조건에 맞는 내역이 없습니다" description="조회 기간이나 필터를 바꾸거나, 새 내역을 추가해보세요." action={<button type="button" onClick={() => onAdd("expense")} className={primaryButton}>내역 추가</button>} /></div>}
        {visible.length > 0 && <p className="px-5 pb-2 pt-3 text-xs text-faint sm:px-6">총 {visible.length}건</p>}
      </section>
    </div>
  );
}

function AssetsPanel({
  records,
  shared,
  year,
  setYear,
  onAdd,
  onOpenDetail,
}: {
  records: FinanceRecord[];
  shared: boolean;
  year: string;
  setYear: (value: string) => void;
  onAdd: (kind?: EntryKind) => void;
  onOpenDetail: (record: FinanceRecord) => void;
}) {
  const [institution, setInstitution] = useState("전체 기관");
  const [status, setStatus] = useState("전체 상태");
  const assets = records.filter((record) => record.kind === "savings" || record.kind === "stock-order");
  const institutionOptions = ["전체 기관", ...new Set(assets.map(record => record.institution).filter((value): value is string => Boolean(value)))];
  // The summary reports the year's assets; only the list below narrows by status.
  const scoped = assets.filter((record) => {
    if (!isAssetInYear({ ...record, recurring: record.kind === "savings" }, year)) return false;
    if (institution !== "전체 기관" && record.institution !== institution) return false;
    return true;
  });
  // A stock order has no lifecycle, so a status can only ever exclude it.
  const visible =
    status === "전체 상태"
      ? scoped
      : scoped.filter((record) => record.kind === "savings" && record.status === status);
  const visibleTotals = totalByCurrency(scoped.filter(record => record.kind === "savings" && record.status !== "closed"));
  const savings = totalByCurrency(scoped.filter((record) => record.kind === "savings" && record.status === "closed")).base;
  const stockTotals = totalByCurrency(scoped.filter((record) => record.kind === "stock-order"));
  const foreignNote = (foreign: typeof visibleTotals.foreign) =>
    foreign.length ? `${foreign.map((entry) => `${entry.code} ${entry.count}건`).join(" · ")} 별도` : "";
  const sharedTotals = sharedAssetTotals(scoped);
  const maturities = assets.filter((record) => record.kind === "savings" && record.maturityDate && record.status !== "closed").sort((left, right) => (left.maturityDate || "").localeCompare(right.maturityDate || ""));
  const summary: { label: string; amount: number; note?: string } = shared
    ? { label: "함께 모으는 돈", amount: sharedTotals.savings + sharedTotals.gye }
    : { label: "운영 계좌 잔액", amount: visibleTotals.base, note: foreignNote(visibleTotals.foreign) };
  const breakdown: { label: string; amount: number; note?: string }[] = shared
    ? [{ label: "적금에 모은 금액", amount: sharedTotals.savings }, { label: "계에 낸 금액", amount: sharedTotals.gye }, { label: "받을 곗돈", amount: sharedTotals.payout }]
    : [{ label: "종료 계좌 기록", amount: savings }, { label: "주식 주문 누적", amount: stockTotals.base, note: foreignNote(stockTotals.foreign) }];
  const filterClass = "h-11 rounded-full border border-line bg-field px-4 text-sm text-body outline-none focus:border-focus focus:ring-2 focus:ring-focus/20 lg:h-10";

  return (
    <div className="space-y-4 lg:space-y-6">
      <section aria-label="자산 요약" className="soft-card p-5 sm:p-6">
        <p className="text-sm text-muted">{summary.label}</p>
        <p className="mt-1 whitespace-nowrap text-[clamp(1.5rem,7.5vw,2.25rem)] font-extrabold leading-tight tabular-nums text-ink">{currency(summary.amount)}</p>
        {summary.note && <p className="mt-1 text-xs text-faint">{summary.note}</p>}
        <dl className="mt-4 space-y-2.5 border-t border-line pt-4">{breakdown.map((item) => <div key={item.label} className="flex items-baseline justify-between gap-3 text-sm"><dt className="break-keep text-muted">{item.label}{item.note && <span className="ml-2 text-xs text-faint">{item.note}</span>}</dt><dd className="whitespace-nowrap font-bold tabular-nums text-body">{currency(item.amount)}</dd></div>)}</dl>
      </section>
      <section className="soft-card overflow-hidden pb-2">
        <div className="flex flex-col gap-3 p-4 pb-2 sm:p-5 sm:pb-3"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="px-1 text-lg font-extrabold text-ink">자산 목록</h2><div className="flex flex-wrap gap-2"><select aria-label="자산 연도" value={year} onChange={(event) => setYear(event.target.value)} className={filterClass}><option>{year}</option><option>{String(Number(year) - 1)}</option><option>{String(Number(year) + 1)}</option></select><button type="button" onClick={() => onAdd("savings")} className={primaryButton}><Icon name="plus" size={15} /> 자산 추가</button></div></div><div className="flex flex-wrap items-center gap-2"><SelectField compact id="asset-institution" label="기관" value={institution} onChange={setInstitution} options={institutionOptions} /><SelectField compact id="asset-status" label="상태" value={status === "전체 상태" ? "전체 상태" : assetStatusLabels[status as AssetStatus]} onChange={(value) => setStatus(value === "전체 상태" ? "전체 상태" : (Object.keys(assetStatusLabels) as AssetStatus[]).find((assetStatus) => assetStatusLabels[assetStatus] === value) || "전체 상태")} options={["전체 상태", ...Object.values(assetStatusLabels)]} /></div></div>
        {visible.map((record) => <button type="button" key={record.id} onClick={() => onOpenDetail(record)} className="flex w-full items-center gap-3 px-5 py-3 text-left transition hover:bg-card-soft focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus sm:px-6"><span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${toneClasses(isGye(record) ? "amber" : entryTones[record.kind], true)}`}><Icon name={recordIcon(record)} size={17} /></span><span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-bold text-ink">{record.title}</span><span className="mt-0.5 block truncate text-xs text-faint">{shared ? [sharedAssetLabel(record), record.institution].filter(Boolean).join(" · ") : `${record.institution || "기관 미입력"} · ${record.account || record.ticker || entryLabels[record.kind]}`}</span></span><span className="hidden sm:block">{record.kind === "stock-order" ? record.side && <SideBadge side={record.side} /> : <StatusBadge status={record.status} />}</span><span className="shrink-0 text-right"><span className="block text-[15px] font-extrabold tabular-nums text-ink">{currency(record.amount, record.currency)}</span><span className="mt-0.5 block text-xs text-faint">{record.maturityDate ? `${isGye(record) ? "수령" : "만기"} ${dateText(record.maturityDate)}` : dateText(record.date)}</span></span></button>)}
        {!visible.length && <div className="p-3 sm:p-4"><EmptyState icon="pie-chart" title="조건에 맞는 자산이 없습니다" description="자산 기록을 추가하거나 필터를 조정해보세요." action={<button type="button" onClick={() => onAdd("savings")} className={primaryButton}>자산 추가</button>} /></div>}
        {visible.length > 0 && <p className="px-5 pb-2 pt-3 text-xs text-faint sm:px-6">총 {visible.length}개</p>}
      </section>
      <section className="soft-card overflow-hidden pb-2">
        <div className="px-5 pb-1 pt-5 sm:px-6"><SectionHeading title={shared ? "만기·곗돈 일정" : "만기 일정"} /></div>
        {maturities.slice(0, 6).map((record) => <button type="button" key={record.id} onClick={() => onOpenDetail(record)} className="flex w-full items-center gap-3 px-5 py-3 text-left transition hover:bg-card-soft focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus sm:px-6"><span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-bold text-ink">{record.title}</span><span className="mt-0.5 block text-xs text-faint">{dateText(record.maturityDate)}</span></span><span className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold ${toneClasses("amber", true)}`}>{formatRelativeDue(record.maturityDate || record.date)}</span><Icon name="chevron-right" size={15} className="shrink-0 text-faint" /></button>)}
        {!maturities.length && <p className="px-5 pb-3 pt-2 text-sm leading-6 text-faint sm:px-6">{shared ? "등록된 일정이 없습니다. 적금 만기일이나 곗돈 받는 날을 추가해보세요." : "등록된 만기 일정이 없습니다. 예금·적금에 만기일을 추가해보세요."}</p>}
      </section>
    </div>
  );
}

type TaskDraft = {
  title: string;
  category: WorkCategory;
  dueDate: string;
  amount: string;
  sentAt: string;
  note: string;
  status: WorkStatus;
};

const taskCategory = (task: WorkItem): WorkCategory => task.category ?? DEFAULT_WORK_CATEGORY;

const taskToDraft = (task: WorkItem): TaskDraft => ({
  title: task.title,
  category: task.categoryId ?? taskCategory(task),
  dueDate: taskDueDate(task),
  amount: task.amount === undefined ? "" : String(task.amount),
  sentAt: task.sentAt ?? "",
  note: task.memo ?? task.description ?? "",
  status: taskStatus(task),
});

function TaskEditModal({
  task,
  categories,
  categoryOptions,
  saving,
  error,
  onClose,
  onSave,
}: {
  task: WorkItem | null;
  categories: WorkCategoryRecord[];
  categoryOptions: string[];
  saving: boolean;
  error: string;
  onClose: () => void;
  onSave: (draft: TaskDraft) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<TaskDraft>(() => task ? taskToDraft(task) : { title: "", category: DEFAULT_WORK_CATEGORY, dueDate: currentDate(), amount: "", sentAt: "", note: "", status: "planned" });
  const [validationError, setValidationError] = useState("");
  const dialogRef = useDialogFocus(Boolean(task), onClose);

  const taskId = task?.id;

  // Keyed on the id, not the row: the caller hands us a fresh object on every
  // store update, and re-seeding the draft there would discard what is typed.
  useEffect(() => {
    if (!taskId) return;
    /* eslint-disable react-hooks/set-state-in-effect -- sync draft when the selected task changes */
    setDraft(taskToDraft(task!));
    setValidationError("");
    /* eslint-enable react-hooks/set-state-in-effect */
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new row for the same task must not reset the draft
  }, [taskId]);

  if (!task) return null;
  const categoryName = categories.find(category => category.id === draft.category)?.name ?? draft.category;
  const update = <K extends keyof TaskDraft>(key: K, value: TaskDraft[K]) => {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setValidationError("");
  };
  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft.title.trim()) {
      setValidationError("작업명을 입력해주세요.");
      return;
    }
    if (!saving && await onSave(draft)) onClose();
  };
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-scrim p-0 backdrop-blur-sm sm:items-center sm:p-6">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="task-edit-title" className="flex max-h-[94vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-[32px] bg-surface shadow-2xl shadow-black/25 sm:max-h-[90vh] sm:rounded-[32px]">
        <div className="flex items-start justify-between border-b border-line px-5 py-5 sm:px-7"><div><h2 id="task-edit-title" className="mt-1 text-xl font-semibold text-ink">작업 수정</h2><p className="mt-1 text-xs text-faint">마감일과 작업 상태를 수정합니다.</p></div><button type="button" onClick={onClose} aria-label="작업 수정 닫기" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full p-2 text-muted hover:bg-card-strong hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-focus lg:h-10 lg:w-10"><Icon name="close" size={20} /></button></div>
        <form onSubmit={handleSubmit} className="overflow-y-auto px-5 py-5 sm:px-7 sm:py-6"><fieldset disabled={saving} className="min-w-0"><div className="grid gap-4 sm:grid-cols-2"><div className="sm:col-span-2"><FieldLabel htmlFor="edit-task-title" required>작업명</FieldLabel><input id="edit-task-title" required maxLength={300} value={draft.title} onChange={(event) => update("title", event.target.value)} className={fieldClass} aria-invalid={Boolean(validationError)} aria-describedby={validationError ? "task-validation-error" : undefined} /></div><div><FieldLabel htmlFor="edit-task-category">카테고리</FieldLabel><div className="relative"><select id="edit-task-category" value={categoryName} onChange={(event) => update("category", categories.find(category => category.name === event.target.value)?.id ?? event.target.value)} className={selectClass}>{[...new Set([...categoryOptions, categoryName].filter(Boolean))].map((category) => <option key={category} value={category} className="bg-surface">{category}</option>)}</select><Icon name="chevron-down" size={15} className="pointer-events-none absolute bottom-[16.5px] right-3 text-faint" /></div></div><div><FieldLabel htmlFor="edit-task-date">마감일</FieldLabel><input id="edit-task-date" type="date" value={draft.dueDate} onChange={(event) => update("dueDate", event.target.value)} className={fieldClass} /></div><div><FieldLabel htmlFor="edit-task-amount">예상 금액</FieldLabel><input id="edit-task-amount" type="number" min="0" max="1000000000000" value={draft.amount} onChange={(event) => update("amount", event.target.value)} className={`${fieldClass} text-right tabular-nums`} placeholder="0" /></div><div><FieldLabel htmlFor="edit-task-sent">발송일</FieldLabel><input id="edit-task-sent" type="date" value={draft.sentAt} onChange={(event) => update("sentAt", event.target.value)} className={fieldClass} /></div><div><FieldLabel htmlFor="edit-task-status">상태</FieldLabel><div className="relative"><select id="edit-task-status" value={draft.status} onChange={(event) => update("status", event.target.value as WorkStatus)} className={selectClass}>{draft.status === "cancelled" && <option value="cancelled" disabled>취소</option>}{taskStatusOptions.map((status) => <option key={status} value={status} className="bg-surface">{taskStatusLabels[status]}</option>)}</select><Icon name="chevron-down" size={15} className="pointer-events-none absolute bottom-[16.5px] right-3 text-faint" /></div></div><div className="sm:col-span-2"><FieldLabel htmlFor="edit-task-note">메모</FieldLabel><textarea id="edit-task-note" rows={3} value={draft.note} onChange={(event) => update("note", event.target.value)} className={`${fieldClass} h-auto resize-none py-3`} placeholder="작업 메모" /></div></div>{validationError && <p id="task-validation-error" role="alert" className="mt-4 flex items-center gap-2 rounded-2xl bg-rose-400/20 px-3 py-2.5 text-xs text-rose-200"><Icon name="info" size={15} />{validationError}</p>}<FormError message={error} /><div className="mt-6 flex flex-col-reverse gap-2 border-t border-line pt-5 sm:flex-row sm:justify-end"><button type="button" onClick={onClose} className="h-11 rounded-full px-5 text-sm text-muted hover:bg-card-strong hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">취소</button><button type="submit" disabled={saving} className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-primary px-6 text-sm font-semibold text-primary-ink hover:bg-primary-strong disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">{saving && <Icon name="refresh" size={16} className="animate-spin" />}변경 저장</button></div></fieldset></form>
      </div>
    </div>
  );
}

function TaskDetailModal({
  task,
  onClose,
  onEdit,
  onDelete,
}: {
  task: WorkItem | null;
  onClose: () => void;
  onEdit: (task: WorkItem) => void;
  onDelete: (task: WorkItem) => void;
}) {
  const dialogRef = useDialogFocus(Boolean(task), onClose);
  if (!task) return null;
  const details: [string, string][] = [
    ["상태", taskStatusLabels[taskStatus(task)]],
    ["카테고리", taskCategory(task)],
    ["마감일", taskDueDate(task) ? dateText(taskDueDate(task)) : "미정"],
    ["예상 금액", task.amount === undefined ? "미입력" : currency(task.amount)],
    ["발송일", task.sentAt ? dateText(task.sentAt) : "미입력"],
  ];
  return <div className="fixed inset-0 z-40 flex items-end justify-center bg-scrim p-0 backdrop-blur-sm sm:items-center sm:p-6"><div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="task-detail-title" className="w-full max-w-lg overflow-hidden rounded-t-[32px] bg-surface shadow-2xl shadow-black/25 sm:rounded-[32px]"><div className="flex items-start justify-between border-b border-line px-5 py-5 sm:px-7"><div><h2 id="task-detail-title" className="mt-2 text-xl font-semibold text-ink">{task.title}</h2><div className="mt-2"><StatusBadge status={taskStatus(task)} /></div></div><button type="button" onClick={onClose} aria-label="작업 상세 닫기" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full p-2 text-muted hover:bg-card-strong hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-focus lg:h-10 lg:w-10"><Icon name="close" size={20} /></button></div><div className="px-5 py-5 sm:px-7"><dl className="divide-y divide-line rounded-3xl bg-card-soft px-4">{details.map(([label, value]) => <div key={label} className="flex items-center justify-between gap-4 py-3 text-sm"><dt className="text-faint">{label}</dt><dd className="text-right text-body">{value}</dd></div>)}</dl>{(task.memo || task.description) && <p className="mt-4 rounded-3xl bg-card px-4 py-3 text-sm leading-6 text-muted">{task.memo || task.description}</p>}<div className="mt-5 flex gap-2"><button type="button" onClick={() => onDelete(task)} className="inline-flex h-11 items-center gap-2 rounded-full bg-rose-400/20 px-4 text-sm font-medium text-rose-200 hover:bg-rose-400/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"><Icon name="trash" size={16} /> 삭제</button><button type="button" onClick={() => onEdit(task)} className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-full bg-card-strong px-4 text-sm font-medium text-ink hover:bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"><Icon name="edit" size={16} /> 수정</button></div></div></div></div>;
}

function TaskDeleteDialog({ task, onClose, onConfirm, saving, error }: { task: WorkItem | null; saving: boolean; error: string; onClose: () => void; onConfirm: () => void }) {
  const dialogRef = useDialogFocus(Boolean(task), onClose);
  if (!task) return null;
  return <div className="fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-5 backdrop-blur-sm"><div ref={dialogRef} role="alertdialog" aria-modal="true" aria-labelledby="task-delete-title" aria-describedby="task-delete-copy" className="w-full max-w-sm rounded-[32px] bg-surface p-6 shadow-2xl shadow-black/25"><span className="flex h-11 w-11 items-center justify-center rounded-3xl bg-rose-400/25 text-rose-200"><Icon name="trash" size={20} /></span><h2 id="task-delete-title" className="mt-5 text-lg font-semibold text-ink">작업을 삭제할까요?</h2><p id="task-delete-copy" className="mt-2 text-sm leading-6 text-muted"><span className="font-medium text-body">{task.title}</span> 작업이 삭제됩니다.</p><FormError message={error} /><div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><button type="button" onClick={onClose} disabled={saving} className="h-11 rounded-full px-4 text-sm text-muted hover:bg-card-strong hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">취소</button><button type="button" onClick={onConfirm} disabled={saving} className="h-11 rounded-full bg-rose-500 px-5 text-sm font-semibold text-rose-950 hover:bg-rose-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">삭제하기</button></div></div></div>;
}

function CategoryManagerModal({
  categories,
  usageCounts,
  saving,
  error,
  onClose,
  onCreate,
  onRename,
  onDelete,
}: {
  categories: WorkCategoryRecord[];
  usageCounts: Record<string, number>;
  saving: boolean;
  error: string;
  onClose: () => void;
  onCreate: (name: string) => Promise<boolean>;
  onRename: (category: WorkCategoryRecord, name: string) => void;
  onDelete: (category: WorkCategoryRecord) => void;
}) {
  // Mounted only while open, so the drafts below belong to one visit and a
  // reopened dialog always shows what is actually saved.
  const dialogRef = useDialogFocus(true, onClose);
  const [names, setNames] = useState<Record<string, string>>({});
  const [newName, setNewName] = useState("");
  const nameOf = (category: WorkCategoryRecord) => names[category.id] ?? category.name;
  return <div className="fixed inset-0 z-[60] flex items-end justify-center bg-scrim p-0 backdrop-blur-sm sm:items-center sm:p-6"><div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="category-manager-title" className="w-full max-w-md overflow-hidden rounded-t-[32px] bg-surface shadow-2xl shadow-black/25 sm:rounded-[32px]">
    <div className="flex items-start justify-between border-b border-line px-5 py-5 sm:px-6"><div><h2 id="category-manager-title" className="mt-2 text-lg font-semibold text-ink">카테고리 관리</h2><p className="mt-1 text-xs text-faint">이름을 바꾸면 해당 카테고리의 작업도 함께 바뀝니다.</p></div><button type="button" onClick={onClose} aria-label="카테고리 관리 닫기" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full p-2 text-muted hover:bg-card-strong hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-focus lg:h-10 lg:w-10"><Icon name="close" size={20} /></button></div>
    <div className="max-h-[60vh] overflow-y-auto px-5 py-4 sm:px-6">
      <ul className="space-y-2">{categories.map((category) => {
        const used = usageCounts[category.name] || 0;
        const renamed = nameOf(category).trim() !== category.name;
        return <li key={category.id} className="rounded-2xl border border-line bg-card-soft p-2.5">
          <div className="flex items-center gap-2">
            <label className="sr-only" htmlFor={`category-name-${category.id}`}>카테고리 이름</label>
            <input id={`category-name-${category.id}`} maxLength={60} value={nameOf(category)} onChange={(event) => setNames((previous) => ({ ...previous, [category.id]: event.target.value }))} className={`${fieldClass} h-11 lg:h-10`} />
            <button type="button" disabled={saving || !renamed || !nameOf(category).trim()} onClick={() => onRename(category, nameOf(category).trim())} className="inline-flex h-11 shrink-0 lg:h-10 items-center gap-1 rounded-full bg-primary px-3 text-xs font-semibold text-primary-ink transition hover:bg-primary-strong disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"><Icon name="check" size={14} /> 저장</button>
            <button type="button" disabled={saving || used > 0 || categories.length <= 1} onClick={() => onDelete(category)} aria-label={`${category.name} 삭제`} className="inline-flex h-11 w-11 shrink-0 lg:h-10 lg:w-10 items-center justify-center rounded-full bg-rose-400/20 text-rose-200 transition hover:bg-rose-400/30 disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"><Icon name="trash" size={15} /></button>
          </div>
          <p className="mt-1.5 px-1 text-xs text-faint">작업 {used}건{used ? " · 삭제하려면 작업의 카테고리를 먼저 옮겨주세요." : categories.length <= 1 ? " · 카테고리는 최소 한 개가 필요합니다." : ""}</p>
        </li>;
      })}</ul>
      <FormError message={error} />
      <form onSubmit={async (event) => { event.preventDefault(); if (!newName.trim() || saving) return; if (await onCreate(newName.trim())) setNewName(""); }} className="mt-4 flex items-center gap-2 border-t border-line pt-4">
        <label className="sr-only" htmlFor="category-new-name">새 카테고리 이름</label>
        <input id="category-new-name" maxLength={60} value={newName} onChange={(event) => setNewName(event.target.value)} className={`${fieldClass} h-11 lg:h-10`} placeholder="예: 온라인 강의" />
        <button type="submit" disabled={saving || !newName.trim()} className="inline-flex h-11 shrink-0 lg:h-10 items-center gap-1 rounded-full bg-primary px-3.5 text-xs font-semibold text-primary-ink transition hover:bg-primary-strong disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"><Icon name="plus" size={14} /> 추가</button>
      </form>
    </div>
  </div></div>;
}

function TasksPanel({
  tasks,
  categories,
  saving,
  error,
  onStatusChange,
  onCreateTask,
  onUpdateTask,
  onDeleteTask,
  onCreateCategory,
  onRenameCategory,
  onDeleteCategory,
}: {
  tasks: WorkItem[];
  categories: WorkCategoryRecord[];
  saving: boolean;
  error: string;
  onStatusChange: (id: string, status: WorkStatus) => void;
  onCreateTask: (task: WorkItem) => Promise<boolean>;
  onUpdateTask: (task: WorkItem) => Promise<boolean>;
  onDeleteTask: (task: WorkItem) => Promise<boolean>;
  onCreateCategory: (name: string) => Promise<boolean>;
  onRenameCategory: (category: WorkCategoryRecord, name: string) => void;
  onDeleteCategory: (category: WorkCategoryRecord) => void;
}) {
  const [statusFilter, setStatusFilter] = useState("전체 상태");
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("전체 카테고리");
  const [year, setYear] = useState(currentYear());
  const [month, setMonth] = useState("");
  const [validationError, setValidationError] = useState("");
  const newTaskId = useRef(createEntityId("work"));
  const [showForm, setShowForm] = useState(false);
  // Dialogs keep an id, not a row: a category rename (or any other write)
  // reaching the store while one is open has to be what the dialog saves.
  const [detailTaskId, setDetailTaskId] = useState<string | null>(null);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [deletingTaskId, setDeletingTaskId] = useState<string | null>(null);
  const [managingCategories, setManagingCategories] = useState(false);
  const [draft, setDraft] = useState({ title: "", category: "", dueDate: currentDate(), amount: "", status: "planned" as WorkStatus });
  const categoryNames = categories.map((category) => category.name);
  const categoryOptions = categoryNames.length ? categoryNames : [DEFAULT_WORK_CATEGORY];
  // A deleted or renamed category must not leave the form pointing at a name
  // the picker no longer offers.
  const draftCategoryName = categories.find(category => category.id === draft.category)?.name ?? draft.category;
  const draftCategory = categoryOptions.includes(draftCategoryName) ? draftCategoryName : categoryOptions[0];
  const taskById = (id: string | null) => (id ? tasks.find((task) => task.id === id) ?? null : null);
  const detailTask = taskById(detailTaskId);
  const editingTask = taskById(editingTaskId);
  const deletingTask = taskById(deletingTaskId);
  const categoryUsage = tasks.reduce<Record<string, number>>((result, task) => {
    const name = taskCategory(task);
    result[name] = (result[name] || 0) + 1;
    return result;
  }, {});
  const filterCategoryName = categories.find(category => category.id === categoryFilter)?.name ?? categoryFilter;
  const activeCategoryFilter = categoryOptions.includes(filterCategoryName) ? filterCategoryName : "전체 카테고리";
  const scoped = tasks.filter((task) => isTaskInPeriod(task, year, month));
  const visible = sortTasksByDeadline(scoped.filter((task) => {
    if (query.trim() && !task.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) return false;
    if (statusFilter !== "전체 상태" && taskStatusLabels[taskStatus(task)] !== statusFilter) return false;
    return activeCategoryFilter === "전체 카테고리" || taskCategory(task) === activeCategoryFilter;
  }));
  const counts = taskStatusOptions.reduce<Record<string, number>>((result, status) => {
    result[status] = scoped.filter((task) => taskStatus(task) === status).length;
    return result;
  }, {});
  const createTask = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    if (!draft.title.trim()) {
      setValidationError("작업명을 입력해주세요.");
      return;
    }
    setValidationError("");
    if (!await onCreateTask({ id: newTaskId.current, title: draft.title.trim(), category: draftCategory, dueDate: draft.dueDate || undefined, amount: draft.amount === "" ? undefined : Number(draft.amount), status: draft.status })) return;
    setDraft({ title: "", category: "", dueDate: currentDate(), amount: "", status: "planned" });
    newTaskId.current = createEntityId("work");
    setShowForm(false);
  };

  /** The year filter above the list already says which year these rows are in. */
  const rowDate = (value?: string) => {
    const date = new Date(`${value}T00:00:00`);
    return value?.startsWith(year) && !Number.isNaN(date.getTime())
      ? date.toLocaleDateString("ko-KR", { month: "long", day: "numeric" })
      : dateText(value);
  };

  return (
    <div className="space-y-5">
      <section aria-label="작업 요약" className="soft-card p-5 sm:p-6">
        <p className="text-sm text-muted">작업 보수 합계</p>
        <p className="mt-1 whitespace-nowrap text-[clamp(1.5rem,7.5vw,2.25rem)] font-extrabold leading-tight tabular-nums text-ink">{currency(scoped.reduce((sum, task) => sum + (task.amount || 0), 0))}</p>
        <ul className="mt-4 flex flex-wrap gap-x-5 gap-y-2 border-t border-line pt-4 text-sm">{taskStatusOptions.map((status) => <li key={status} className="flex items-center gap-2 text-muted">{taskStatusLabels[status]}<b className="font-extrabold tabular-nums text-ink">{counts[status]}건</b></li>)}</ul>
      </section>
      <section className="soft-card">
        <div className="flex flex-col gap-3 border-b border-line p-4 sm:p-5"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="px-1 text-lg font-extrabold text-ink">작업 목록</h2><button type="button" onClick={() => setShowForm((value) => !value)} className={primaryButton}><Icon name="plus" size={15} /> 작업 추가</button></div><div className="grid grid-cols-2 gap-2 md:flex md:flex-wrap md:items-center [&>*]:min-w-0 max-[379px]:[&>div]:col-span-2"><select aria-label="작업 연도" value={year} onChange={(event) => setYear(event.target.value)} className="h-11 rounded-full border border-line bg-field px-4 text-sm text-body outline-none focus:border-focus focus:ring-2 focus:ring-focus/20 lg:h-10"><option>{year}</option><option>{String(Number(year) - 1)}</option><option>{String(Number(year) + 1)}</option></select><select aria-label="작업 월" value={month} onChange={(event) => setMonth(event.target.value)} className="h-11 rounded-full border border-line bg-field px-4 text-sm text-body outline-none focus:border-focus focus:ring-2 focus:ring-focus/20 lg:h-10"><option value="">전체 월</option>{Array.from({ length: 12 }, (_, index) => <option key={index + 1} value={String(index + 1).padStart(2, "0")}>{index + 1}월</option>)}</select><SelectField compact id="work-status" label="작업 상태" value={statusFilter} onChange={setStatusFilter} options={["전체 상태", ...taskStatusOptions.map((status) => taskStatusLabels[status])]} /><SelectField compact id="work-category" label="카테고리" value={activeCategoryFilter} onChange={value => setCategoryFilter(categories.find(category => category.name === value)?.id ?? value)} options={["전체 카테고리", ...categoryOptions]} /><button type="button" onClick={() => setManagingCategories(true)} className={`${quietButton} col-span-2 whitespace-nowrap`}><Icon name="settings" size={14} /> 카테고리 관리</button></div><label className="block"><span className="sr-only">작업명 검색</span><input value={query} onChange={event => setQuery(event.target.value)} placeholder="작업명 검색 · 마감 빠른 순" className="h-11 w-full rounded-full border border-line bg-field px-4 text-sm text-body outline-none focus:border-focus focus:ring-2 focus:ring-focus/20 lg:h-10" /></label></div>
        {showForm && <form onSubmit={createTask} className="grid gap-3 border-b border-line bg-card-soft p-4 sm:grid-cols-2 sm:p-5"><div className="sm:col-span-2"><FieldLabel htmlFor="task-title" required>작업명</FieldLabel><input id="task-title" required maxLength={300} value={draft.title} onChange={(event) => setDraft((value) => ({ ...value, title: event.target.value }))} className={fieldClass} placeholder="예: 강의 자료 정리" /></div><div><SelectField id="task-category" label="카테고리" value={draftCategory} onChange={(value) => setDraft((previous) => ({ ...previous, category: categories.find(category => category.name === value)?.id ?? value }))} options={categoryOptions} /></div><div><FieldLabel htmlFor="task-due-date">마감일</FieldLabel><input id="task-due-date" type="date" value={draft.dueDate} onChange={(event) => setDraft((value) => ({ ...value, dueDate: event.target.value }))} className={fieldClass} /></div><div><FieldLabel htmlFor="task-amount">예상 금액</FieldLabel><input id="task-amount" type="number" min="0" max="1000000000000" value={draft.amount} onChange={(event) => setDraft((value) => ({ ...value, amount: event.target.value }))} className={`${fieldClass} text-right tabular-nums`} placeholder="0" /></div><div><SelectField id="task-new-status" label="상태" value={taskStatusLabels[draft.status]} onChange={(value) => setDraft((previous) => ({ ...previous, status: taskStatusOptions.find((status) => taskStatusLabels[status] === value) || "planned" }))} options={taskStatusOptions.map((status) => taskStatusLabels[status])} /></div><div className="sm:col-span-2"><FormError message={error} /></div>{validationError && <p role="alert" className="text-xs text-rose-300 sm:col-span-2">{validationError}</p>}<div className="flex items-end justify-end gap-2 sm:col-span-2"><button type="button" onClick={() => setShowForm(false)} className="h-11 rounded-full px-4 text-xs text-muted hover:bg-card-strong hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-focus lg:h-10">취소</button><button type="submit" disabled={saving} className="disabled:opacity-50 h-11 rounded-full bg-primary px-5 text-xs font-semibold text-primary-ink hover:bg-primary-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-focus lg:h-10">작업 저장</button></div></form>}
        <div className="divide-y divide-line">{visible.map((task) => <div key={task.id} className="px-5 py-4 sm:px-6 lg:flex lg:items-center lg:gap-4">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${toneClasses(taskTones[taskStatus(task)] ?? "sky", true)}`}><Icon name="briefcase" size={17} /></span>
            <div className="min-w-0 flex-1">
              <h3 className="truncate text-[15px] font-bold text-ink">{task.title}</h3>
              <p className="mt-0.5 truncate text-xs text-faint">{[taskDueDate(task) ? `마감 ${rowDate(taskDueDate(task))}` : "마감일 미정", task.sentAt ? `발송 ${rowDate(task.sentAt)}` : "", taskCategory(task)].filter(Boolean).join(" · ")}</p>
            </div>
            {task.amount !== undefined && <span className="shrink-0 text-[15px] font-extrabold tabular-nums text-ink">{currency(task.amount)}</span>}
          </div>
          <div className="mt-3 flex items-center gap-2 lg:mt-0">
            <label className="sr-only" htmlFor={`status-${task.id}`}>상태 변경</label>
            <select id={`status-${task.id}`} value={taskStatus(task)} disabled={saving} onChange={(event) => onStatusChange(task.id, event.target.value as WorkStatus)} className="h-11 min-w-0 flex-1 rounded-full border border-line bg-field px-4 text-sm text-body outline-none focus:border-focus focus:ring-2 focus:ring-focus/20 lg:h-10 lg:w-32 lg:flex-none">{taskStatus(task) === "cancelled" && <option value="cancelled" disabled>취소</option>}{taskStatusOptions.map((status) => <option key={status} value={status}>{taskStatusLabels[status]}</option>)}</select>
            {/* One tap to the next step; the narrowest phones keep the full list above instead. */}
            {taskStatus(task) !== "paid" && taskStatus(task) !== "cancelled" && <button type="button" disabled={saving} onClick={() => onStatusChange(task.id, taskNextStatus[taskStatus(task)])} className={`${quietButton} shrink-0 whitespace-nowrap max-[359px]:hidden`}><Icon name="check" size={14} /> {taskStatusLabels[taskNextStatus[taskStatus(task)]]}</button>}
            <button type="button" onClick={() => setDetailTaskId(task.id)} aria-label="상세" title="상세" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-card-strong text-body transition hover:bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-focus lg:h-10 lg:w-10"><Icon name="more" size={17} /></button>
          </div>
        </div>)}{!visible.length && <div className="p-4 sm:p-5"><EmptyState icon="briefcase" title="조건에 맞는 작업이 없습니다" description="작업을 추가하거나 조회 조건을 바꿔보세요." action={<button type="button" onClick={() => setShowForm(true)} className="min-h-11 rounded-full bg-primary px-3.5 py-2 text-xs font-semibold text-primary-ink hover:bg-primary-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-focus lg:min-h-0">작업 추가</button>} /></div>}</div>
        <div className="border-t border-line px-4 py-3 text-xs text-faint sm:px-5">총 {visible.length}건 · 상태 변경은 바로 저장됩니다. 마감일 미정 작업은 전체 월에서 조회하세요.</div>
      </section>
      <TaskDetailModal task={detailTask} onClose={() => setDetailTaskId(null)} onEdit={(task) => { setDetailTaskId(null); setEditingTaskId(task.id); }} onDelete={(task) => { setDetailTaskId(null); setDeletingTaskId(task.id); }} />
      {managingCategories && <CategoryManagerModal categories={categories} usageCounts={categoryUsage} saving={saving} error={error} onClose={() => { if (!saving) setManagingCategories(false); }} onCreate={onCreateCategory} onRename={onRenameCategory} onDelete={onDeleteCategory} />}
      <TaskEditModal task={editingTask} categories={categories} categoryOptions={categoryOptions} saving={saving} error={error} onClose={() => { if (!saving) setEditingTaskId(null); }} onSave={(nextDraft) => {
        if (!editingTask) return Promise.resolve(false);
        const selectedCategory = categories.find(category => category.id === nextDraft.category)?.name ?? nextDraft.category;
        return onUpdateTask({ ...editingTask, title: nextDraft.title.trim(), category: categoryNames.includes(selectedCategory) ? selectedCategory : taskCategory(editingTask), dueDate: nextDraft.dueDate || undefined, workDate: nextDraft.dueDate ? editingTask.workDate : undefined, amount: nextDraft.amount === "" ? undefined : Number(nextDraft.amount), sentAt: nextDraft.sentAt || undefined, memo: nextDraft.note.trim() || undefined, description: nextDraft.note.trim() || undefined, status: nextDraft.status === taskStatus(editingTask) ? editingTask.status : nextDraft.status });
      }} />
      <TaskDeleteDialog task={deletingTask} saving={saving} error={error} onClose={() => { if (!saving) setDeletingTaskId(null); }} onConfirm={async () => { if (deletingTask && await onDeleteTask(deletingTask)) { setDeletingTaskId(null); setDetailTaskId(null); } }} />
    </div>
  );
}

const subscribeToClient = () => () => {};

export default function GagebuDashboard(props: { demo?: boolean }) {
  // Local dates and browser storage must be read after hydration, not at build time.
  const client = useSyncExternalStore(subscribeToClient, () => true, () => false);
  return client ? <Dashboard {...props} /> : <div role="status" className="min-h-screen bg-app p-8 text-muted">가계부를 불러오는 중…</div>;
}

function Dashboard({ demo = false }: { demo?: boolean }) {
  const [repositories] = useState(() => (demo ? createDemoRepositories() : createDataRepositories()));

  const accountName = useAccountName();

  const [ledger, setLedger] = useState<LedgerKey>("personal");
  const shared = ledger === "shared";
  const [activeView, setActiveView] = useState<ViewKey>("overview");
  const [selectedMonth, setSelectedMonth] = useState(currentMonth());
  const [selectedYear, setSelectedYear] = useState(currentYear());
  const [transactions, setTransactions] = useState<DomainTransaction[]>([]);
  const [savingsAccounts, setSavingsAccounts] = useState<SavingsAccount[]>([]);
  const [stockOrders, setStockOrders] = useState<StockOrder[]>([]);
  const [workItems, setWorkItems] = useState<DomainWorkItem[]>([]);
  const [workCategories, setWorkCategories] = useState<WorkCategoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [sharedTransactions, setSharedTransactions] = useState<SharedTransaction[]>([]);
  const [sharedAssets, setSharedAssets] = useState<SharedAsset[]>([]);
  const [sharedLoading, setSharedLoading] = useState(true);
  const [sharedError, setSharedError] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const entryIdRef = useRef<string | null>(null);
  const beginSave = () => {
    if (savingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    setError("");
    return true;
  };
  const endSave = () => { savingRef.current = false; setSaving(false); };
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [entryOpen, setEntryOpen] = useState(false);
  const [editingRecord, setEditingRecord] = useState<FinanceRecord | null>(null);
  const [importing, setImporting] = useState(false);
  const [entryDraft, setEntryDraft] = useState<EntryDraft>(defaultDraft());
  const [detailRecord, setDetailRecord] = useState<FinanceRecord | null>(null);
  const [deleteRecord, setDeleteRecord] = useState<FinanceRecord | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);

  useEffect(() => {
    // The audit script has no way to tell which backend is live; seeding the
    // local keys while Firebase answers would measure one set and describe another.
    // Demo runs on in-memory repositories, so seeding the local keys would
    // measure a page that never reads them.
    document.documentElement.dataset.storageMode = demo ? "demo" : isFirebaseConfigured ? "firebase" : "local";
  }, [demo]);

  useEffect(() => {
    let active = true;
    const unsubscribers: (() => void)[] = [];
    const ready = new Set<string>();
    const onError = (reason: unknown) => {
      if (!active) return;
      setError(reason instanceof Error ? reason.message : "저장된 기록을 불러오지 못했습니다.");
      setLoading(false);
    };
    const onReady = (key: string) => () => {
      ready.add(key);
      if (active && ready.size === 5) setLoading(false);
    };
    void repositories.initializeWorkCategories().then(async () => {
      if (!active) return;
      const stops = await Promise.all([
        repositories.transactions.subscribe(items => active && setTransactions(items), onError, onReady("transactions")),
        repositories.savingsAccounts.subscribe(items => active && setSavingsAccounts(items), onError, onReady("savings")),
        repositories.stockOrders.subscribe(items => active && setStockOrders(items), onError, onReady("stocks")),
        repositories.workItems.subscribe(items => active && setWorkItems(items), onError, onReady("work")),
        repositories.workCategories.subscribe(items => active && setWorkCategories(items), onError, onReady("categories")),
      ]);
      if (active) unsubscribers.push(...stops);
      else stops.forEach(stop => stop());
    }).catch(onError);
    return () => { active = false; unsubscribers.forEach(stop => stop()); };
  }, [repositories]);

  // Read only while it is on screen, and reported apart from the records above:
  // a refused shared ledger must not put an error over the user's own.
  useEffect(() => {
    if (!shared) return;
    let active = true;
    const unsubscribers: (() => void)[] = [];
    const ready = new Set<string>();
    const onError = () => {
      if (!active) return;
      setSharedError("공동가계부를 불러오지 못했습니다. 잠시 후 새로고침해주세요.");
      setSharedLoading(false);
    };
    const onReady = (key: string) => () => {
      ready.add(key);
      if (!active || ready.size < 2) return;
      setSharedError("");
      setSharedLoading(false);
    };
    void Promise.all([
      repositories.sharedTransactions.subscribe(items => active && setSharedTransactions(items), onError, onReady("transactions")),
      repositories.sharedAssets.subscribe(items => active && setSharedAssets(items), onError, onReady("assets")),
    ]).then(stops => {
      if (active) unsubscribers.push(...stops);
      else stops.forEach(stop => stop());
    }).catch(onError);
    return () => { active = false; unsubscribers.forEach(stop => stop()); };
  }, [repositories, shared]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(""), 3500);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  const records = useMemo(
    () => shared
      ? toFinanceRecords(sharedTransactions, sharedAssets, [], currentDate())
      : toFinanceRecords(transactions, savingsAccounts, stockOrders, currentDate()),
    [shared, sharedTransactions, sharedAssets, transactions, savingsAccounts, stockOrders],
  );

  const existingFingerprints = useMemo(
    () =>
      [...transactions, ...savingsAccounts, ...stockOrders, ...workItems]
        .map((item) => item.fingerprint)
        .filter((fingerprint): fingerprint is string => Boolean(fingerprint)),
    [savingsAccounts, stockOrders, transactions, workItems],
  );

  const changeLedger = (next: LedgerKey) => {
    setLedger(next);
    setError("");
    // 작업 관리 exists in the personal ledger only.
    if (next === "shared" && activeView === "tasks") setActiveView("overview");
  };

  const openAdd = (kind: EntryKind = activeView === "assets" ? "savings" : "expense", assetType: SavingsAssetType = shared ? "savings" : "deposit") => {
    setError("");
    entryIdRef.current = createEntityId("record");
    setEditingRecord(null);
    setEntryDraft({ ...defaultDraft(kind), assetType });
    setEntryOpen(true);
    setDetailRecord(null);
  };

  const openEdit = (record: FinanceRecord) => {
    setError("");
    entryIdRef.current = record.id;
    setEditingRecord(record);
    setEntryDraft(recordToDraft(record));
    setEntryOpen(true);
    setDetailRecord(null);
  };

  const collectionOf = (kind: EntryKind) =>
    kind === "savings" ? "savings" : kind === "stock-order" ? "stocks" : "transactions";

  const removeExistingRecord = async (record: FinanceRecord) => {
    if (record.kind === "savings") return (shared ? repositories.sharedAssets : repositories.savingsAccounts).remove(record.id);
    if (record.kind === "stock-order") return repositories.stockOrders.remove(record.id);
    return (shared ? repositories.sharedTransactions : repositories.transactions).remove(record.id);
  };

  const handleSaveDraft = async (draft: EntryDraft) => {
    const amount = draftAmount(draft);
    const id = editingRecord?.id || (entryIdRef.current ??= createEntityId("record"));
    const existingSaving = savingsAccounts.find((account) => account.id === id);
    const existingOrder = stockOrders.find((order) => order.id === id);
    const existingTransaction = transactions.find((transaction) => transaction.id === id);
    // source records where a record came from, not who last touched it, so an
    // imported record stays imported after the user edits it.
    const sourceOf = (existing?: { source?: RecordSource }): RecordSource => existing?.source ?? "manual";
    if (!beginSave()) return false;
    setError("");
    try {
      if (shared) {
        // An edit by the other person does not change who added the row.
        const recordedBy = editingRecord ? editingRecord.recordedBy : accountName;
        if (draft.kind === "savings") {
          await repositories.sharedAssets.upsert(draftToSharedAsset(draft, id, recordedBy, currentDate(), sharedAssets.find((asset) => asset.id === id)));
        } else {
          await repositories.sharedTransactions.upsert(draftToSharedTransaction(draft, id, recordedBy, sharedTransactions.find((transaction) => transaction.id === id)));
        }
      } else if (draft.kind === "savings") {
        // Same as the stock branch: the local repository replaces the stored item
        // wholesale, so spread the existing account before the form's own fields.
        await repositories.savingsAccounts.upsert({
          ...existingSaving,
          id,
          source: sourceOf(existingSaving),
          institution: draft.institution.trim() || "기관 미입력",
          accountName: draft.title.trim(),
          assetType: draft.assetType,
          principal: amount,
          balance: draft.balance ? Number(draft.balance) : amount,
          monthlyContribution: draft.monthlyContribution ? Number(draft.monthlyContribution) : undefined,
          startDate: draft.date,
          maturityDate: draft.maturityDate || undefined,
          closedAt:
            draft.status === "closed"
              ? existingSaving?.closedAt || currentDate()
              : undefined,
          memo: draft.note.trim() || undefined,
        });
      } else if (draft.kind === "stock-order") {
        // The form does not own every stock-order field (currency, fee), and the
        // local repository replaces the stored item wholesale, so keep the rest.
        await repositories.stockOrders.upsert({
          ...existingOrder,
          id,
          source: sourceOf(existingOrder),
          broker: draft.institution.trim() || undefined,
          ticker: draft.ticker.trim().toUpperCase(),
          currency: draft.currency,
          name: draft.title.trim() || undefined,
          side: draft.side,
          quantity: Number(draft.quantity),
          unitPrice: Number(draft.unitPrice),
          totalAmount: amount,
          principalOrBalance: draft.principalOrBalance ? Number(draft.principalOrBalance) : undefined,
          orderDate: draft.date,
          memo: draft.note.trim() || undefined,
        });
      } else {
        const isExpense = draft.kind === "expense";
        await repositories.transactions.upsert({
          ...existingTransaction,
          id,
          source: sourceOf(existingTransaction),
          type: isExpense ? "expense" : "income",
          category: isExpense ? draft.category : draft.kind === "salary" ? "급여" : draft.kind === "side-income" ? "부수입" : "수입",
          amount,
          memo: draft.title.trim() || entryLabels[draft.kind],
          date: draft.date,
          ...(isExpense
            ? { workItemId: undefined, incomeDetails: undefined, expenseDetails: { paymentMethod: draft.account.trim() || undefined, merchant: draft.source.trim() || undefined, note: draft.note.trim() || undefined } }
            : {
                expenseDetails: undefined,
                workItemId: draft.workItemId || undefined,
                incomeDetails: {
                  ...existingTransaction?.incomeDetails,
                  source: draft.kind === "salary" ? "salary" : draft.kind === "side-income" ? "side-income" : "other",
                  employer: draft.kind === "salary" ? draft.source.trim() || undefined : undefined,
                  payer: draft.kind === "salary" ? undefined : draft.source.trim() || undefined,
                  netAmount: draft.kind === "salary" ? amount : undefined,
                  count: draft.kind === "side-income" && draft.count ? Number(draft.count) : undefined,
                  month: draft.payMonth || undefined,
                  paymentDate: draft.account.trim() || undefined,
                  workItemId: draft.workItemId || undefined,
                  note: draft.note.trim() || undefined,
                },
              }),
        });
      }
      if (editingRecord && collectionOf(editingRecord.kind) !== collectionOf(draft.kind)) {
        await removeExistingRecord(editingRecord);
      }
      setEntryOpen(false);
      setEditingRecord(null);
      setToast(editingRecord ? "내역을 수정했습니다." : "내역을 저장했습니다.");
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "내역을 저장하지 못했습니다. 잠시 후 다시 시도해주세요.");
    } finally {
      endSave();
    }
  };

  const updateGye = async (record: FinanceRecord, change: (asset: SharedAsset) => SharedAsset, done: string) => {
    const asset = sharedAssets.find((item) => item.id === record.id);
    if (!asset || !beginSave()) return;
    setError("");
    try {
      await repositories.sharedAssets.upsert(change(asset));
      setToast(done);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "납입 내역을 저장하지 못했습니다. 잠시 후 다시 시도해주세요.");
    } finally {
      endSave();
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteRecord) return;
    if (!beginSave()) return false;
    setError("");
    try {
      await removeExistingRecord(deleteRecord);
      setDeleteRecord(null);
      setDetailRecord(null);
      setToast("내역을 삭제했습니다.");
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "내역을 삭제하지 못했습니다. 잠시 후 다시 시도해주세요.");
    } finally {
      endSave();
    }
  };

  const handleCreateTask = async (task: WorkItem) => {
    if (!beginSave()) return false;
    setError("");
    try {
      await repositories.workItems.upsert({ source: "manual", ...task, categoryId: workCategoryFor(task, workCategories)?.id });
      setToast("작업을 추가했습니다.");
      return true;
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "작업을 저장하지 못했습니다.");
      return false;
    } finally {
      endSave();
    }
  };

  const handleTaskStatus = async (id: string, status: WorkStatus) => {
    const task = workItems.find((item) => item.id === id);
    if (!task) return;
    if (!beginSave()) return false;
    try {
      await repositories.workItems.upsert({ ...task, status });
      setToast("작업 상태를 변경했습니다.");
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "작업 상태를 변경하지 못했습니다.");
    } finally {
      endSave();
    }
  };

  const handleUpdateTask = async (task: WorkItem) => {
    if (!beginSave()) return false;
    setError("");
    try {
      await repositories.workItems.upsert({ ...task, source: task.source || "manual", categoryId: workCategories.find(category => category.name === task.category)?.id ?? task.categoryId });
      setToast("작업을 수정했습니다.");
      return true;
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "작업을 수정하지 못했습니다.");
      return false;
    } finally {
      endSave();
    }
  };

  const handleDeleteTask = async (task: WorkItem) => {
    if (!beginSave()) return false;
    setError("");
    try {
      await repositories.workItems.remove(task.id);
      setToast("작업을 삭제했습니다.");
      return true;
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "작업을 삭제하지 못했습니다.");
      return false;
    } finally {
      endSave();
    }
  };

  const displayedWorkItems = useMemo(() => workItems.map(item => ({ ...item, category: workCategoryName(item, workCategories) })), [workItems, workCategories]);

  const sortedWorkCategories = useMemo(() => sortWorkCategories(workCategories), [workCategories]);

  const categoryTaskCount = (name: string) =>
    displayedWorkItems.filter((item) => item.category === name).length;

  const handleCreateCategory = async (name: string) => {
    if (workCategories.some((category) => category.name === name)) {
      setError("같은 이름의 카테고리가 이미 있습니다.");
      return false;
    }
    if (!beginSave()) return false;
    setError("");
    try {
      const lastOrder = workCategories.reduce((max, category) => Math.max(max, category.order ?? 0), -1);
      await repositories.workCategories.upsert({
        id: createEntityId("category"),
        name,
        order: lastOrder + 1,
        source: "manual",
      });
      setToast("카테고리를 추가했습니다.");
      return true;
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "카테고리를 추가하지 못했습니다.");
      return false;
    } finally {
      endSave();
    }
  };

  const handleRenameCategory = async (category: WorkCategoryRecord, name: string) => {
    if (name === category.name) return;
    if (workCategories.some((other) => other.id !== category.id && other.name === name)) {
      setError("같은 이름의 카테고리가 이미 있습니다.");
      return;
    }
    if (!beginSave()) return false;
    setError("");
    try {
      await repositories.renameWorkCategory(category.id, name);
      setToast("카테고리 이름을 바꿨습니다.");
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "카테고리 이름을 바꾸지 못했습니다.");
    } finally {
      endSave();
    }
  };

  const handleDeleteCategory = async (category: WorkCategoryRecord) => {
    const used = categoryTaskCount(category.name);
    if (used) {
      setError(`${category.name} 카테고리를 쓰는 작업이 ${used}건 있습니다. 작업의 카테고리를 먼저 옮겨주세요.`);
      return;
    }
    if (workCategories.length <= 1) {
      setError("카테고리는 최소 한 개가 필요합니다.");
      return;
    }
    if (!beginSave()) return false;
    setError("");
    try {
      await repositories.workCategories.remove(category.id);
      setToast("카테고리를 삭제했습니다.");
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "카테고리를 삭제하지 못했습니다.");
    } finally {
      endSave();
    }
  };

  /** Reports the failure back to the modal instead of closing it, so a retry
   *  keeps the preview the user already confirmed. */
  const handleImport = async (file: File): Promise<string | null> => {
    setError("");
    setImporting(true);
    try {
      const result = await importXlsxFile(file, repositories, { existingFingerprints });
      const savedTotal = Object.values(result.saved).reduce((sum, value) => sum + value, 0);
      setImportOpen(false);
      setToast(
        savedTotal
          ? `${savedTotal}건을 저장했습니다${result.skippedExisting ? ` · 중복 ${result.skippedExisting}건 제외` : ""}.`
          : result.records.length || result.skippedExisting || result.counts.duplicates
            ? "새로 저장할 내역이 없습니다. 중복 내역을 확인해보세요."
            : "저장할 데이터 행이 없습니다.",
      );
      return null;
    } catch (reason: unknown) {
      const message = reason instanceof Error ? reason.message : "엑셀 내역을 저장하지 못했습니다.";
      setError(message);
      return message;
    } finally {
      setImporting(false);
    }
  };

  const visibleNavItems = shared ? sharedNavItems : navItems;
  const activeNav = visibleNavItems.find((item) => item.key === activeView) || visibleNavItems[0];
  const visibleLoading = shared ? sharedLoading : loading;
  const visibleError = error || (shared ? sharedError : "");

  return (
    <div
      data-ledger={ledger}
      className="relative min-h-screen bg-app text-body selection:bg-hero selection:text-hero-ink"
      onClickCapture={(event) => {
        // Safari touch does not focus buttons; record the opener before a dialog mounts.
        if (event.target instanceof Element) event.target.closest("button")?.focus({ preventScroll: true });
      }}
    >
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[248px] flex-col border-r border-line bg-surface lg:flex">
        <div className="px-6 pb-1 pt-7">
          <p className="text-xl font-extrabold text-ink">가계부</p>
          <p className="mt-1 text-xs text-faint">오늘도 알뜰하게 ✿</p>
        </div>
        <div className="flex px-4 pt-5"><LedgerSwitch ledger={ledger} onChange={changeLedger} /></div>
        <nav aria-label="주 메뉴" className="flex-1 space-y-1 px-4 py-5">
          {visibleNavItems.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setActiveView(item.key)}
              aria-current={activeView === item.key ? "page" : undefined}
              className={`flex w-full items-center gap-3 rounded-full px-4 py-3 text-left text-[15px] transition focus:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
                activeView === item.key ? "bg-hero font-bold text-hero-ink" : "text-muted hover:bg-hover hover:text-ink"
              }`}
            >
              <Icon name={item.icon} size={18} />
              {item.label}
            </button>
          ))}
        </nav>
        <div className="space-y-2 p-4">
          <button type="button" onClick={() => setBackupOpen(true)} className="min-h-11 w-full rounded-full bg-card-strong px-4 text-left text-sm text-body transition hover:bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">백업·복원</button>
          <div className="flex items-center gap-2 px-4 py-2" aria-label="저장 상태">
            <span className={`h-2 w-2 rounded-full ${visibleError ? "bg-rose-400" : saving || importing ? "bg-amber-400" : "bg-emerald-400"}`} />
            <span role="status" className="text-xs text-faint">{visibleLoading ? "불러오는 중…" : saving ? "저장 중…" : importing ? "처리 중…" : visibleError ? "저장 확인 필요" : toast ? "처리 완료" : demo ? "데모 · 임시 기록" : "기록 조회 완료"}</span>
          </div>
        </div>
      </aside>

      <div className="relative lg:pl-[248px]">
        <header className="sticky top-0 z-20 bg-app/90 backdrop-blur-xl">
          <div className="mx-auto flex h-16 max-w-[1080px] items-center gap-2 px-4 sm:px-7 lg:h-20">
            {/* On phones the ledger is the title; the tab bar below names the page. */}
            <div className="flex min-w-0 flex-1 lg:hidden"><LedgerSwitch ledger={ledger} onChange={changeLedger} /></div>
            <div className="sr-only lg:not-sr-only lg:min-w-0 lg:flex-1">
              <h1 className="truncate text-2xl font-extrabold text-ink">{activeNav.label}</h1>
              {demo && <p className="mt-0.5 text-xs text-amber-200">{demoNotice}</p>}
            </div>
            <ThemeToggle />
            {/* Wrapped, not hidden per button: the pill's own display would win over `hidden`. */}
            <div className="hidden items-center gap-2 lg:flex">
              {!shared && <button type="button" onClick={() => setImportOpen(true)} className={quietButton}><Icon name="upload" size={15} /> 가져오기</button>}
              <button type="button" onClick={() => openAdd()} className={primaryButton}><Icon name="plus" size={16} /> 새 내역</button>
              <AuthAccountControls />
            </div>
          </div>
          {demo && <p className="px-4 pb-2 text-center text-xs text-amber-200 lg:hidden">{demoNotice}</p>}
        </header>

        <main className="mx-auto max-w-[1080px] px-4 pb-28 pt-1 sm:px-7 lg:pb-12">
          {visibleError && <div role="alert" className="mb-4 flex items-start gap-3 rounded-3xl bg-rose-400/20 px-4 py-3 text-sm text-rose-100"><Icon name="info" size={17} className="mt-0.5 text-rose-200" /><div className="flex-1"><p className="font-bold">작업을 완료하지 못했습니다.</p><p className="mt-1 text-xs text-rose-200">{visibleError}</p></div><button type="button" onClick={() => { setError(""); setSharedError(""); }} aria-label="오류 닫기" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full p-1 text-rose-200 hover:bg-rose-400/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus lg:h-8 lg:w-8"><Icon name="close" size={15} /></button></div>}
          {activeView === "overview" && <OverviewPanel records={records} shared={shared} tasks={displayedWorkItems} month={selectedMonth} loading={visibleLoading} onMonthChange={setSelectedMonth} onNavigate={setActiveView} onAdd={openAdd} onOpenDetail={setDetailRecord} />}
          {activeView === "transactions" && <TransactionsPanel key={ledger} records={records} shared={shared} month={selectedMonth} setMonth={setSelectedMonth} year={selectedYear} setYear={setSelectedYear} onAdd={openAdd} onOpenDetail={setDetailRecord} />}
          {activeView === "assets" && <AssetsPanel key={ledger} records={records} shared={shared} year={selectedYear} setYear={setSelectedYear} onAdd={openAdd} onOpenDetail={setDetailRecord} />}
          {activeView === "tasks" && <TasksPanel error={error} tasks={displayedWorkItems} categories={sortedWorkCategories} saving={saving} onStatusChange={handleTaskStatus} onCreateTask={handleCreateTask} onUpdateTask={handleUpdateTask} onDeleteTask={handleDeleteTask} onCreateCategory={handleCreateCategory} onRenameCategory={handleRenameCategory} onDeleteCategory={handleDeleteCategory} />}
          {/* What the sidebar and header hold on a wide screen. */}
          <div className="mt-8 flex flex-wrap justify-center gap-2 lg:hidden">
            <button type="button" onClick={() => setBackupOpen(true)} className={quietButton}>백업·복원</button>
            {!shared && <button type="button" onClick={() => setImportOpen(true)} className={quietButton}>엑셀 가져오기</button>}
            <AuthAccountControls />
          </div>
        </main>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-surface/95 backdrop-blur-xl lg:hidden">
        <div className="mx-auto flex max-w-2xl items-center gap-2 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 min-[360px]:px-3">
          <nav aria-label="모바일 메뉴" style={{ gridTemplateColumns: `repeat(${visibleNavItems.length}, minmax(0, 1fr))` }} className="grid min-w-0 flex-1 gap-1">
            {visibleNavItems.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveView(item.key)}
                aria-current={activeView === item.key ? "page" : undefined}
                className={`flex min-h-[52px] min-w-0 flex-col items-center justify-center gap-1 rounded-2xl px-0.5 leading-tight transition focus:outline-none focus-visible:ring-2 focus-visible:ring-focus ${
                  activeView === item.key ? "bg-hero text-hero-ink" : "text-muted hover:bg-hover hover:text-ink"
                }`}
              >
                <Icon name={item.icon} size={19} />
                <span className={`whitespace-nowrap text-[11px] max-[359px]:text-[10px] ${activeView === item.key ? "font-bold" : ""}`}>{item.label}</span>
              </button>
            ))}
          </nav>
          <button type="button" onClick={() => openAdd()} aria-label="새 내역" className="flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-full bg-primary text-primary-ink shadow-lg shadow-black/15 transition hover:bg-primary-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface"><Icon name="plus" size={24} /></button>
        </div>
      </div>

      {toast && <div role="status" aria-live="polite" className="fixed bottom-24 left-1/2 z-[70] flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full bg-primary px-5 py-3 text-sm font-bold text-primary-ink shadow-xl shadow-black/20 lg:bottom-6"><Icon name="check" size={16} />{toast}</div>}
      <DetailModal record={records.find((item) => item.id === detailRecord?.id) ?? detailRecord} shared={shared} saving={saving} error={error}
        onPay={(record, date) => updateGye(record, (asset) => addGyePayment(asset, date), "납입을 기록했습니다.")}
        onUnpay={(record, date) => updateGye(record, (asset) => removeGyePayment(asset, date), "납입 기록을 취소했습니다.")} onClose={() => setDetailRecord(null)} onEdit={openEdit} onDelete={(record) => { setDetailRecord(null); setDeleteRecord(record); }} />
      <DeleteDialog saving={saving} error={error} record={deleteRecord} shared={shared} onClose={() => { if (!saving) setDeleteRecord(null); }} onConfirm={handleDeleteConfirm} />
      <EntryModal error={error} open={entryOpen} initial={entryDraft} editingId={editingRecord?.id} shared={shared} workItems={displayedWorkItems} saving={saving} onClose={() => { if (!saving) { setEntryOpen(false); setEditingRecord(null); } }} onSave={handleSaveDraft} />
      {importOpen && <ImportModal importing={importing} onClose={() => { if (!importing) setImportOpen(false); }} onImport={handleImport} existingFingerprints={existingFingerprints} />}
      {backupOpen && <BackupModal repositories={repositories} onClose={() => setBackupOpen(false)} onSaved={setToast} onBusyChange={setImporting} onError={setError} />}
    </div>
  );
}
