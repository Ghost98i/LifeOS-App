import React, { useEffect, useState } from 'react';
import { ArrowUpDown, Check, GripVertical, Trash2 } from 'lucide-react';
import { LifeOSState } from '../types';
import { fmtDate, fmtMoney, formatMoney, parseDecimalInput } from '../lib/storage';
import { getFinanceAccountIcon } from '../lib/financeIcons';
import { AppIcon } from './AppIcon';
import { PrivateFinancialText, PrivacyInput, PrivacyAmount } from './PrivacyAmount';
import {
  calcAccountsTotal,
  calcDebtsTotal,
  calcInvestmentsTotal,
  calcNetWorth,
} from '../lib/calculations';
import { FinanceAgreementsSection } from './FinanceAgreementsSection';
import { maskFinancialText } from '../lib/financialPrivacy';
import { requestConfirm } from '../lib/confirmDialog';
import { usePointerVerticalReorder } from '../hooks/usePointerVerticalReorder';
import { reorderFinanceAccounts } from '../lib/reorderFlows';

const CLEAN_FOCUS_RING =
  'outline-none focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/70';

interface FinanceAccountsViewProps {
  state: LifeOSState;
  onUpdateState: (updater: (draft: LifeOSState) => void) => void;
  onAddAccount: (name: string, balance: number, currency?: string) => void;
  onDeleteAccount: (id: string) => void;
  onAddDebt: (name: string, amount: number, monthlyPayment: number, dueDate: string | null) => void;
  onDeleteDebt: (id: string) => void;
  onAddInvestment: (name: string, amount: number) => void;
  onDeleteInvestment: (id: string) => void;
  onOpenTransfer?: () => void;
  onOpenReconcile?: (accountId: string) => void;
  initialReorderingAccounts?: boolean;
}

export const FinanceAccountsView: React.FC<FinanceAccountsViewProps> = ({
  state,
  onUpdateState,
  onAddAccount,
  onDeleteAccount,
  onAddDebt,
  onDeleteDebt,
  onAddInvestment,
  onDeleteInvestment,
  onOpenReconcile,
  initialReorderingAccounts = false,
}) => {
  const [isReorderingAccounts, setIsReorderingAccounts] = useState(initialReorderingAccounts);
  // Modal states for adding entities
  const [isAddAccountOpen, setIsAddAccountOpen] = useState(false);
  const [accName, setAccName] = useState('');
  const [accBalance, setAccBalance] = useState('');
  const [accCurrency, setAccCurrency] = useState<'UYU' | 'USD'>('UYU');
  const [accError, setAccError] = useState<string | null>(null);

  const [isAddDebtOpen, setIsAddDebtOpen] = useState(false);
  const [debtName, setDebtName] = useState('');
  const [debtAmount, setDebtAmount] = useState('');
  const [debtMonthlyPayment, setDebtMonthlyPayment] = useState('');
  const [debtDueDate, setDebtDueDate] = useState('');

  const [isAddInvOpen, setIsAddInvOpen] = useState(false);
  const [invName, setInvName] = useState('');
  const [invAmount, setInvAmount] = useState('');

  // Computations
  const accounts = state.finance?.accounts || [];
  const canReorderAccounts = accounts.length >= 2;
  const activeReorderAccounts = isReorderingAccounts && canReorderAccounts;
  const accountsReorder = usePointerVerticalReorder({
    itemIds: accounts.map((a) => a.id),
    disabled: !activeReorderAccounts,
    onReorder: (fromIndex, toIndex) => {
      onUpdateState((draft) => {
        if (!draft.finance) return;
        reorderFinanceAccounts(draft.finance, fromIndex, toIndex);
      });
    },
  });

  useEffect(() => {
    if (!canReorderAccounts && isReorderingAccounts) {
      setIsReorderingAccounts(false);
    }
  }, [canReorderAccounts, isReorderingAccounts]);

  useEffect(() => {
    if (!activeReorderAccounts) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !accountsReorder.isDragging) {
        setIsReorderingAccounts(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeReorderAccounts, accountsReorder.isDragging]);
  const debts = state.finance?.debts || [];
  const investments = state.finance?.investments || [];
  const agreements = state.finance?.agreements || [];
  const activeAgreements = agreements.filter((a) => a.status !== 'cancelled');

  const totalEnCuentasUYU = calcAccountsTotal(state, 'UYU');
  const totalInvs = calcInvestmentsTotal(state);
  const totalDebtsUYU = calcDebtsTotal(state, 'UYU');
  const patrimonioNetoUYU = calcNetWorth(state, 'UYU');

  const totalEnCuentasUSD = calcAccountsTotal(state, 'USD');
  const totalDebtsUSD = calcDebtsTotal(state, 'USD');
  const patrimonioNetoUSD = calcNetWorth(state, 'USD');

  const hasUYUAccount = accounts.some((a) => (a.currency || 'UYU').toUpperCase() === 'UYU');
  const hasUYUAgreement = activeAgreements.some((a) => (a.currency || 'UYU').toUpperCase() === 'UYU');
  const hasUSDAccount = accounts.some((a) => (a.currency || 'UYU').toUpperCase() === 'USD');
  const hasUSDAgreement = activeAgreements.some((a) => (a.currency || 'UYU').toUpperCase() === 'USD');

  const showUSD = hasUSDAccount || hasUSDAgreement || totalEnCuentasUSD !== 0 || totalDebtsUSD !== 0;
  const showUYU =
    hasUYUAccount ||
    hasUYUAgreement ||
    investments.length > 0 ||
    debts.length > 0 ||
    totalEnCuentasUYU !== 0 ||
    totalDebtsUYU !== 0 ||
    !showUSD;

  const excludedLegacyDebtIds = new Set(
    activeAgreements.map((a) => a.linkedLegacyDebtId).filter(Boolean)
  );
  const unlinkedLegacyDebtsTotal = debts
    .filter((d) => !excludedLegacyDebtIds.has(d.id))
    .reduce((s, d) => s + Number(d.amount || 0), 0);

  const isPureLiquidityUYU =
    totalInvs === 0 &&
    totalDebtsUYU === 0 &&
    activeAgreements.filter((a) => (a.currency || 'UYU').toUpperCase() === 'UYU').length === 0;

  const isPureLiquidityUSD =
    totalDebtsUSD === 0 &&
    activeAgreements.filter((a) => (a.currency || 'UYU').toUpperCase() === 'USD').length === 0;

  const handleCreateAccount = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = accName.trim();
    if (!trimmedName) {
      setAccError('Escribí un nombre para la cuenta.');
      return;
    }
    const normalizedName = trimmedName.toLocaleLowerCase('es-UY');
    const duplicate = accounts.find(
      (acc) =>
        acc.name.trim().toLocaleLowerCase('es-UY') === normalizedName &&
        (acc.currency || 'UYU').trim().toUpperCase() === accCurrency
    );
    if (duplicate) {
      setAccError(`Ya existe una cuenta "${duplicate.name}" en ${accCurrency}.`);
      return;
    }
    const parsed = parseDecimalInput(accBalance.trim() || '0');
    if (parsed.error || parsed.value === null) {
      setAccError(parsed.error || 'Saldo inicial inválido.');
      return;
    }
    setAccError(null);
    onAddAccount(trimmedName, parsed.value, accCurrency);
    setAccName('');
    setAccBalance('');
    setAccCurrency('UYU');
    setIsAddAccountOpen(false);
  };

  const handleCreateDebt = (e: React.FormEvent) => {
    e.preventDefault();
    if (!debtName.trim() || !Number(debtAmount)) return;
    onAddDebt(
      debtName.trim(),
      Number(debtAmount),
      Number(debtMonthlyPayment) || 0,
      debtDueDate || null
    );
    setDebtName('');
    setDebtAmount('');
    setDebtMonthlyPayment('');
    setDebtDueDate('');
    setIsAddDebtOpen(false);
  };

  const handleCreateInv = (e: React.FormEvent) => {
    e.preventDefault();
    if (!invName.trim() || !Number(invAmount)) return;
    onAddInvestment(invName.trim(), Number(invAmount));
    setInvName('');
    setInvAmount('');
    setIsAddInvOpen(false);
  };

  return (
    <div className="space-y-7 animate-in fade-in">
      {/* SECTION 1: Cuentas Líquidas (Core Answer to "¿Dónde está mi dinero?") */}
      <section className="space-y-4 pt-0.5">
        {/* Header & Quick Actions */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base sm:text-lg font-extrabold tracking-tight text-[var(--finance-text-primary)]">
                Tus cuentas
              </h2>
              <span className="px-2 py-0.5 rounded-md text-[11px] tabular-nums font-semibold bg-[var(--finance-surface-subtle)] text-[var(--finance-text-secondary)]">
                {accounts.length}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            {canReorderAccounts && (
              <button
                type="button"
                onClick={() => setIsReorderingAccounts((prev) => !prev)}
                data-finance-accounts-reorder-toggle="true"
                aria-pressed={activeReorderAccounts}
                aria-label={activeReorderAccounts ? 'Terminar de reordenar' : 'Reordenar'}
                title={activeReorderAccounts ? 'Terminar de reordenar' : 'Reordenar'}
                className={`min-h-[40px] text-xs font-semibold rounded-xl border inline-flex items-center justify-center cursor-pointer transition-all ${CLEAN_FOCUS_RING} ${
                  activeReorderAccounts
                    ? 'px-3 gap-1.5 border-[#4F46E5] bg-[#4F46E5]/10 text-[#4F46E5] dark:text-[#818CF8]'
                    : 'w-10 finance-control hover:border-[var(--finance-border-strong)]'
                }`}
              >
                {activeReorderAccounts ? (
                  <>
                    <Check className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                    <span>Listo</span>
                  </>
                ) : (
                  <ArrowUpDown className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => setIsAddAccountOpen(true)}
              className={`py-2 px-4 text-xs font-bold rounded-xl bg-[#4F46E5] hover:bg-[#4338CA] text-white flex items-center justify-center gap-1.5 cursor-pointer shadow-xs active:scale-95 transition-all min-h-[40px] ${CLEAN_FOCUS_RING}`}
            >
              <AppIcon name="plus" className="h-4 w-4" />
              <span>Nueva cuenta</span>
            </button>
          </div>
        </div>

        {/* Accounts Cards Grid (Adaptive: 1 col for 1 account, 2 cols for 2 accounts, 3 cols on lg for 3+) */}
        {accounts.length === 0 ? (
          <div className="p-8 text-center rounded-2xl border border-dashed border-[var(--finance-border)] bg-[var(--finance-surface-subtle)] space-y-3">
            <div className="w-10 h-10 rounded-2xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mx-auto">
              <AppIcon name="wallet" className="h-5 w-5" />
            </div>
            <div>
              <h3 className="font-extrabold text-sm text-[var(--finance-text-primary)]">
                Sin cuentas
              </h3>
              <p className="text-xs text-[var(--finance-text-muted)] max-w-sm mx-auto mt-1">
                Agregá una cuenta para registrar saldos y movimientos.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsAddAccountOpen(true)}
              className={`py-2 px-4 rounded-xl text-xs font-bold bg-[#4F46E5] text-white hover:bg-[#4338CA] cursor-pointer shadow-xs inline-flex items-center gap-1.5 ${CLEAN_FOCUS_RING}`}
            >
              <AppIcon name="plus" className="h-3.5 w-3.5" />
              <span>Crear cuenta</span>
            </button>
          </div>
        ) : (
          <div
            data-accounts-grid="true"
            data-accounts-grid-cols={accounts.length === 1 ? '1' : accounts.length === 2 ? '2' : '3'}
            className={
              accounts.length === 1
                ? 'grid grid-cols-1 gap-3.5'
                : accounts.length === 2
                ? 'grid grid-cols-1 md:grid-cols-2 gap-3.5'
                : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5'
            }
          >
            {accounts.map((account, accountIdx) => {
              const hasRecentRecon = Boolean(account.lastReconciledAt);
              const accountIconMeta = getFinanceAccountIcon(account.name);
              const AccountIcon = accountIconMeta.icon;
              const accountItemProps = accountsReorder.getItemProps(accountIdx);
              const isDraggingAccount = accountItemProps['data-dragging'] === 'true';
              const safeAccountLabel = maskFinancialText(account.name, Boolean(state.settings.privacyMode));
              return (
                <div
                  key={account.id}
                  {...accountItemProps}
                  data-finance-account-card={account.id}
                  className={`finance-surface-raised p-4 sm:p-5 rounded-2xl border flex flex-col justify-between gap-3.5 transition-all shadow-2xs ${
                    isDraggingAccount
                      ? 'bg-white dark:bg-[#0D111A] border-[#4F46E5] ring-2 ring-[#4F46E5]/50 shadow-xl z-20'
                      : 'border-[var(--finance-border)] hover:border-[var(--finance-border-strong)]'
                  }`}
                >
                  {/* Top: Optional Drag Handle + Icon Badge + Name + Currency + Consistent Trash2 Delete Button */}
                  <div className="flex min-w-0 items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      {activeReorderAccounts && (
                        <button
                          {...accountsReorder.getHandleProps(accountIdx, safeAccountLabel)}
                          data-finance-account-handle="true"
                          className={`-ml-1 flex h-9 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--finance-text-muted)] hover:text-[var(--finance-text-primary)] cursor-grab active:cursor-grabbing transition-colors ${CLEAN_FOCUS_RING}`}
                        >
                          <GripVertical className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )}
                      <div
                        data-finance-account-icon={accountIconMeta.iconName}
                        className={`h-9 w-9 rounded-xl border flex items-center justify-center shrink-0 ${accountIconMeta.containerClass}`}
                        aria-hidden="true"
                      >
                        <AccountIcon className={`h-4 w-4 ${accountIconMeta.iconClass}`} strokeWidth={1.85} />
                      </div>
                      <div className="flex items-center gap-2 flex-wrap min-w-0 flex-1">
                        <span className="min-w-0 max-w-full font-bold text-sm text-[var(--finance-text-primary)] break-words [overflow-wrap:anywhere]">
                          <PrivateFinancialText>{account.name}</PrivateFinancialText>
                        </span>
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[var(--finance-surface-subtle)] text-[var(--finance-text-secondary)] shrink-0">
                          {(account.currency || 'UYU').toUpperCase()}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        void requestConfirm({
                          title: 'Eliminar cuenta financiera',
                          message: maskFinancialText(
                            `¿Eliminar la cuenta "${account.name}"? Solo se permite si no tiene movimientos registrados.`,
                            Boolean(state.settings.privacyMode)
                          ),
                          confirmLabel: 'Eliminar cuenta',
                          tone: 'danger',
                        }).then((confirmed) => {
                          if (confirmed) onDeleteAccount(account.id);
                        });
                      }}
                      className={`h-8 w-8 inline-flex items-center justify-center -mr-1 -mt-0.5 rounded-lg text-[var(--finance-text-muted)] hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer transition-colors shrink-0 ${CLEAN_FOCUS_RING}`}
                      aria-label={maskFinancialText(`Eliminar cuenta ${account.name}`, Boolean(state.settings.privacyMode))}
                      title="Eliminar cuenta"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>

                  {/* Middle: Prominent Balance */}
                  <div>
                    <PrivacyAmount
                      as="div"
                      className="text-2xl sm:text-3xl font-black tracking-tight tabular-nums text-[var(--finance-text-primary)]"
                    >
                      {formatMoney(account.balance, account.currency || 'UYU')}
                    </PrivacyAmount>
                  </div>

                  {/* Bottom: Last reconciliation & Contextual Conciliar button */}
                  <div className="pt-2.5 border-t border-[var(--finance-border)] flex items-center justify-between gap-2">
                    <span className="text-xs text-[var(--finance-text-muted)] truncate">
                      {hasRecentRecon
                        ? `Conciliada ${fmtDate(account.lastReconciledAt!)}`
                        : 'Sin conciliación previa'}
                    </span>

                    {onOpenReconcile && (
                      <button
                        type="button"
                        onClick={() => onOpenReconcile(account.id)}
                        className="finance-control py-1 px-2.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors shrink-0"
                        title={maskFinancialText(`Conciliar saldo real de ${account.name}`, Boolean(state.settings.privacyMode))}
                      >
                        <AppIcon
                          name="check"
                          className={`h-3 w-3 ${
                            hasRecentRecon ? 'text-emerald-500' : 'text-[var(--finance-text-muted)]'
                          }`}
                        />
                        <span>Conciliar</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* BLOQUE A: Patrimonio por moneda */}
      <section className="finance-surface rounded-2xl border border-[var(--finance-border)] p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
          <div>
            <h2 className="text-base sm:text-lg font-extrabold tracking-tight text-[var(--finance-text-primary)]">
              Patrimonio por moneda
            </h2>
            <p className="text-xs text-[var(--finance-text-muted)] mt-0.5">
                Cuentas e inversiones menos deudas. No equivale al dinero disponible.
            </p>
          </div>
        </div>

        <div className="space-y-3.5">
          {showUYU && (
            <div className="pt-3.5 border-t border-[var(--finance-border)] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-5 flex-wrap">
                <span className="self-start sm:self-center px-2 py-0.5 rounded-md text-xs font-bold bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 shrink-0">
                  UYU
                </span>

                {isPureLiquidityUYU ? (
                  <div className="flex items-center gap-2 text-xs text-[var(--finance-text-muted)]">
                    <span>Solo cuentas; no incluye activos externos ni deudas.</span>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:flex sm:flex-wrap sm:items-center gap-2 sm:gap-4 text-xs">
                    <div className="flex sm:block items-baseline justify-between gap-2">
                      <span className="text-[11px] font-semibold text-[var(--finance-text-muted)] block">
                        Liquidez registrada
                      </span>
                      <PrivacyAmount as="span" className="text-sm sm:text-base font-bold tabular-nums text-[var(--finance-text-primary)]">
                        {formatMoney(totalEnCuentasUYU, 'UYU')}
                      </PrivacyAmount>
                    </div>

                    <span className="hidden sm:inline text-sm font-bold text-[var(--finance-text-muted)] select-none" aria-hidden="true">
                      +
                    </span>

                    <div className="flex sm:block items-baseline justify-between gap-2">
                      <span className="text-[11px] font-semibold text-[var(--finance-text-muted)] block">
                        Inversiones y activos
                      </span>
                      <PrivacyAmount as="span" className="text-sm sm:text-base font-bold tabular-nums text-[var(--finance-text-primary)]">
                        {formatMoney(totalInvs, 'UYU')}
                      </PrivacyAmount>
                    </div>

                    <span className="hidden sm:inline text-sm font-bold text-[var(--finance-text-muted)] select-none" aria-hidden="true">
                      −
                    </span>

                    <div className="flex sm:block items-baseline justify-between gap-2">
                      <span className="text-[11px] font-semibold text-[var(--finance-text-muted)] block">
                        Pasivos computados
                      </span>
                      <PrivacyAmount as="span" className="text-sm sm:text-base font-bold tabular-nums text-rose-500">
                        {formatMoney(totalDebtsUYU, 'UYU')}
                      </PrivacyAmount>
                    </div>
                  </div>
                )}
              </div>

              <div className="pt-2.5 lg:pt-0 lg:pl-6 border-t lg:border-t-0 lg:border-l border-[var(--finance-border)] flex lg:block items-baseline justify-between gap-3 shrink-0 lg:text-right">
                <span className="text-xs font-bold text-[var(--finance-text-secondary)] block">
                  Patrimonio neto UYU
                </span>
                <PrivacyAmount
                  as="span"
                  className={`text-lg sm:text-xl font-black tabular-nums ${
                    patrimonioNetoUYU < 0 ? 'text-rose-500' : 'text-[var(--finance-text-primary)]'
                  }`}
                >
                  {formatMoney(patrimonioNetoUYU, 'UYU')}
                </PrivacyAmount>
              </div>
            </div>
          )}

          {showUSD && (
            <div className="pt-3.5 border-t border-[var(--finance-border)] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-5 flex-wrap">
                <span className="self-start sm:self-center px-2 py-0.5 rounded-md text-xs font-bold bg-[var(--finance-surface-subtle)] text-[var(--finance-text-secondary)] shrink-0">
                  USD
                </span>

                {isPureLiquidityUSD ? (
                  <div className="flex items-center gap-2 text-xs text-[var(--finance-text-muted)]">
                    <span>Solo cuentas en USD; no incluye deudas.</span>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:flex sm:flex-wrap sm:items-center gap-2 sm:gap-4 text-xs">
                    <div className="flex sm:block items-baseline justify-between gap-2">
                      <span className="text-[11px] font-semibold text-[var(--finance-text-muted)] block">
                        Liquidez registrada
                      </span>
                      <PrivacyAmount as="span" className="text-sm sm:text-base font-bold tabular-nums text-[var(--finance-text-primary)]">
                        {formatMoney(totalEnCuentasUSD, 'USD')}
                      </PrivacyAmount>
                    </div>

                    <span className="hidden sm:inline text-sm font-bold text-[var(--finance-text-muted)] select-none" aria-hidden="true">
                      −
                    </span>

                    <div className="flex sm:block items-baseline justify-between gap-2">
                      <span className="text-[11px] font-semibold text-[var(--finance-text-muted)] block">
                        Pasivos computados
                      </span>
                      <PrivacyAmount as="span" className="text-sm sm:text-base font-bold tabular-nums text-rose-500">
                        {formatMoney(totalDebtsUSD, 'USD')}
                      </PrivacyAmount>
                    </div>
                  </div>
                )}
              </div>

              <div className="pt-2.5 lg:pt-0 lg:pl-6 border-t lg:border-t-0 lg:border-l border-[var(--finance-border)] flex lg:block items-baseline justify-between gap-3 shrink-0 lg:text-right">
                <span className="text-xs font-bold text-[var(--finance-text-secondary)] block">
                  Patrimonio neto USD
                </span>
                <PrivacyAmount
                  as="span"
                  className={`text-lg sm:text-xl font-black tabular-nums ${
                    patrimonioNetoUSD < 0 ? 'text-rose-500' : 'text-[var(--finance-text-primary)]'
                  }`}
                >
                  {formatMoney(patrimonioNetoUSD, 'USD')}
                </PrivacyAmount>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* BLOQUE B: Acuerdos y financiaciones (Sección independiente sobre el fondo principal) */}
      <FinanceAgreementsSection state={state} onUpdateState={onUpdateState} />

      {/* BLOQUE C: Inversiones y otros pasivos (Dos paneles independientes) */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Panel 1: Inversiones y activos */}
        <div className="finance-surface rounded-2xl border border-[var(--finance-border)] p-4 sm:p-5 space-y-3.5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-[var(--finance-text-primary)]">
                Inversiones y activos
              </h3>
              {investments.length > 0 ? (
                <span className="text-xs text-[var(--finance-text-muted)] block mt-0.5">
                  Subtotal UYU:{' '}
                  <PrivacyAmount as="strong" className="font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                    +{fmtMoney(totalInvs)}
                  </PrivacyAmount>
                </span>
              ) : (
                <span className="text-xs text-[var(--finance-text-muted)] block mt-0.5">
                  Activos y reservas registradas fuera de cuentas operativas
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setIsAddInvOpen(true)}
              className="text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer shrink-0"
            >
              + Registrar activo
            </button>
          </div>

          {investments.length === 0 ? (
            <p className="text-xs text-[var(--finance-text-muted)]">Sin inversiones registradas.</p>
          ) : (
            <div className="divide-y divide-[var(--finance-border)] border-t border-[var(--finance-border)]">
              {investments.map((inv) => (
                <div
                  key={inv.id}
                  className="py-3 first:pt-3 last:pb-0.5 flex items-center justify-between gap-3 text-xs"
                >
                  <span className="font-semibold text-[var(--finance-text-primary)] min-w-0 break-words [overflow-wrap:anywhere]">
                    <PrivateFinancialText>{inv.name}</PrivateFinancialText>
                  </span>

                  <div className="flex items-center gap-2.5 shrink-0">
                    <PrivacyAmount as="span" className="font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                      +{fmtMoney(inv.amount)}
                    </PrivacyAmount>
                    <button
                      type="button"
                      onClick={() => onDeleteInvestment(inv.id)}
                      className={`h-8 w-8 inline-flex items-center justify-center rounded-lg text-[var(--finance-text-muted)] hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer transition-colors ${CLEAN_FOCUS_RING}`}
                      aria-label={maskFinancialText(`Eliminar inversión ${inv.name}`, Boolean(state.settings.privacyMode))}
                      title="Eliminar inversión"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Panel 2: Otros pasivos registrados */}
        <div className="finance-surface rounded-2xl border border-[var(--finance-border)] p-4 sm:p-5 space-y-3.5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-[var(--finance-text-primary)]">
                Otras deudas registradas
              </h3>
              {debts.length > 0 ? (
                <span className="text-xs text-[var(--finance-text-muted)] block mt-0.5">
                  Deudas sin acuerdo vinculado (UYU):{' '}
                  <PrivacyAmount
                    as="strong"
                    className={`font-bold tabular-nums ${
                      unlinkedLegacyDebtsTotal > 0 ? 'text-rose-500' : 'text-[var(--finance-text-secondary)]'
                    }`}
                  >
                    {fmtMoney(unlinkedLegacyDebtsTotal)}
                  </PrivacyAmount>
                </span>
              ) : (
                <span className="text-xs text-[var(--finance-text-muted)] block mt-0.5">
                  Deudas y obligaciones fijas sin cronograma en Acuerdos
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setIsAddDebtOpen(true)}
              className="text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer shrink-0"
            >
              + Registrar deuda
            </button>
          </div>

          {debts.length === 0 ? (
            <p className="text-xs text-[var(--finance-text-muted)]">Sin deudas registradas.</p>
          ) : (
            <div className="divide-y divide-[var(--finance-border)] border-t border-[var(--finance-border)]">
              {debts.map((d) => {
                const linkedAgreement = activeAgreements.find((a) => a.linkedLegacyDebtId === d.id);
                return (
                  <div
                    key={d.id}
                    className={`py-3 first:pt-3 last:pb-0.5 flex items-start sm:items-center justify-between gap-3 text-xs ${
                      linkedAgreement ? 'opacity-75' : ''
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex min-w-0 items-center gap-2 flex-wrap">
                        <span
                          className={`min-w-0 max-w-full font-semibold break-words [overflow-wrap:anywhere] ${
                            linkedAgreement ? 'text-[var(--finance-text-secondary)]' : 'text-[var(--finance-text-primary)]'
                          }`}
                        >
                          <PrivateFinancialText>{d.name}</PrivateFinancialText>
                        </span>
                        {linkedAgreement && (
                          <span
                            className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-[var(--finance-surface-subtle)] border border-[var(--finance-border)] text-[var(--finance-text-secondary)]"
                            title={maskFinancialText(`Vinculada al acuerdo "${linkedAgreement.title}"`, Boolean(state.settings.privacyMode))}
                          >
                            Contabilizada en Acuerdos · Excluida de este subtotal
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-[var(--finance-text-muted)] block">
                        {d.monthlyPayment ? (
                          <>
                            Cuota mes: <PrivacyAmount as="span">{fmtMoney(d.monthlyPayment)}</PrivacyAmount>
                          </>
                        ) : (
                          'Sin cuota fija'
                        )}
                        {d.dueDate ? ` · Vence ${fmtDate(d.dueDate)}` : ''}
                      </span>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <div className="text-right">
                        {linkedAgreement && (
                          <span className="text-[10px] text-[var(--finance-text-muted)] block">
                            Importe original
                          </span>
                        )}
                        <PrivacyAmount
                          as="span"
                          className={`tabular-nums ${
                            linkedAgreement
                              ? 'font-semibold text-[var(--finance-text-muted)]'
                              : 'font-bold text-rose-500'
                          }`}
                        >
                          {fmtMoney(d.amount)}
                        </PrivacyAmount>
                      </div>
                      <button
                        type="button"
                        onClick={() => onDeleteDebt(d.id)}
                        className={`h-8 w-8 inline-flex items-center justify-center rounded-lg text-[var(--finance-text-muted)] hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer transition-colors ${CLEAN_FOCUS_RING}`}
                        aria-label={maskFinancialText(`Eliminar deuda ${d.name}`, Boolean(state.settings.privacyMode))}
                        title="Eliminar deuda"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Modal: Add Account */}
      {isAddAccountOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4 bg-black/60 backdrop-blur-xs animate-in fade-in"
          onClick={() => setIsAddAccountOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Nueva cuenta"
            className="flex w-full max-w-sm max-h-[90dvh] flex-col overflow-hidden bg-[var(--card)] border border-[var(--border)] rounded-t-2xl sm:rounded-2xl shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div aria-hidden="true" className="mx-auto mt-2.5 mb-0.5 h-1 w-10 shrink-0 rounded-full bg-slate-300/80 dark:bg-white/20 sm:hidden" />
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--border)]/60 px-5 py-3.5 sm:px-6">
              <h3 className="font-extrabold text-sm text-[var(--text)]">Nueva cuenta</h3>
              <button
                type="button"
                onClick={() => setIsAddAccountOpen(false)}
                aria-label="Cerrar"
                className={`h-11 w-11 sm:h-8 sm:w-8 inline-flex items-center justify-center text-[var(--text-faint)] hover:text-[var(--text)] hover:bg-[var(--surface-muted)] rounded-lg cursor-pointer ${CLEAN_FOCUS_RING}`}
              >
                <AppIcon name="x" className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreateAccount} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-6 space-y-3">
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)] block mb-1">
                  Nombre de la cuenta
                </label>
                <PrivacyInput maskText
                  required
                  autoFocus
                  type="text"
                  value={accName}
                  onChange={(e) => {
                    setAccName(e.target.value);
                    if (accError) setAccError(null);
                  }}
                  placeholder="Ej. Banco, Efectivo, Prex..."
                  className="w-full p-2.5 text-xs rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-indigo-500 font-medium"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)] block mb-1">
                  Saldo inicial
                </label>
                <PrivacyInput
                  type="text"
                  inputMode="decimal"
                  value={accBalance}
                  onChange={(e) => {
                    setAccBalance(e.target.value);
                    if (accError) setAccError(null);
                  }}
                  placeholder="0,00"
                  className="w-full p-2.5 text-xs font-bold tabular-nums rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)] block mb-1">
                  Moneda
                </label>
                <select
                  value={accCurrency}
                  onChange={(e) => {
                    setAccCurrency(e.target.value as 'UYU' | 'USD');
                    if (accError) setAccError(null);
                  }}
                  className="w-full p-2.5 text-xs rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-indigo-500 font-medium"
                >
                  <option value="UYU">UYU ($U - Pesos Uruguayos)</option>
                  <option value="USD">USD (US$ - Dólares)</option>
                </select>
              </div>
              {accError && (
                <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-400">
                  {accError}
                </p>
              )}
              <button
                type="submit"
                className="w-full py-2.5 text-xs font-bold rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer shadow-xs active:scale-95 transition-all min-h-[44px]"
              >
                Crear cuenta
              </button>
            </form>
          </div>
        </div>
      )}



      {/* Modal: Add Debt */}
      {isAddDebtOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4 bg-black/60 backdrop-blur-xs animate-in fade-in"
          onClick={() => setIsAddDebtOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Registrar deuda"
            className="flex w-full max-w-sm max-h-[90dvh] flex-col overflow-hidden bg-[var(--card)] border border-[var(--border)] rounded-t-2xl sm:rounded-2xl shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div aria-hidden="true" className="mx-auto mt-2.5 mb-0.5 h-1 w-10 shrink-0 rounded-full bg-slate-300/80 dark:bg-white/20 sm:hidden" />
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--border)]/60 px-5 py-3.5 sm:px-6">
              <h3 className="font-extrabold text-sm text-[var(--text)]">Registrar deuda</h3>
              <button
                type="button"
                onClick={() => setIsAddDebtOpen(false)}
                aria-label="Cerrar"
                className={`h-11 w-11 sm:h-8 sm:w-8 inline-flex items-center justify-center text-[var(--text-faint)] hover:text-[var(--text)] hover:bg-[var(--surface-muted)] rounded-lg cursor-pointer ${CLEAN_FOCUS_RING}`}
              >
                <AppIcon name="x" className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreateDebt} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-6 space-y-3">
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)] block mb-1">
                  Acreedor o concepto
                </label>
                <PrivacyInput maskText
                  required
                  autoFocus
                  type="text"
                  value={debtName}
                  onChange={(e) => setDebtName(e.target.value)}
                  placeholder="Ej. Tarjeta de crédito, Préstamo..."
                  className="celestian-clean-field w-full p-2.5 text-xs rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)] font-medium"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)] block mb-1">
                  Monto total
                </label>
                <PrivacyInput
                  required
                  type="number"
                  inputMode="decimal"
                  step="any"
                  value={debtAmount}
                  onChange={(e) => setDebtAmount(e.target.value)}
                  placeholder="0.00"
                  className="celestian-clean-field w-full p-2.5 text-xs font-bold tabular-nums rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)]"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)] block mb-1">
                  Cuota mensual (opcional)
                </label>
                <PrivacyInput
                  type="number"
                  inputMode="decimal"
                  step="any"
                  value={debtMonthlyPayment}
                  onChange={(e) => setDebtMonthlyPayment(e.target.value)}
                  placeholder="0.00"
                  className="celestian-clean-field w-full p-2.5 text-xs font-bold tabular-nums rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)]"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)] block mb-1">
                  Fecha de vencimiento (opcional)
                </label>
                <input
                  type="date"
                  value={debtDueDate}
                  onChange={(e) => setDebtDueDate(e.target.value)}
                  className="w-full p-2.5 text-xs rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-indigo-500"
                />
              </div>
              <button
                type="submit"
                className="w-full py-2.5 text-xs font-bold rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer shadow-xs active:scale-95 transition-all min-h-[44px]"
              >
                Guardar deuda
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Add Investment */}
      {isAddInvOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4 bg-black/60 backdrop-blur-xs animate-in fade-in"
          onClick={() => setIsAddInvOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Registrar activo o inversión"
            className="flex w-full max-w-sm max-h-[90dvh] flex-col overflow-hidden bg-[var(--card)] border border-[var(--border)] rounded-t-2xl sm:rounded-2xl shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div aria-hidden="true" className="mx-auto mt-2.5 mb-0.5 h-1 w-10 shrink-0 rounded-full bg-slate-300/80 dark:bg-white/20 sm:hidden" />
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--border)]/60 px-5 py-3.5 sm:px-6">
              <h3 className="font-extrabold text-sm text-[var(--text)]">Registrar activo o inversión</h3>
              <button
                type="button"
                onClick={() => setIsAddInvOpen(false)}
                aria-label="Cerrar"
                className={`h-11 w-11 sm:h-8 sm:w-8 inline-flex items-center justify-center text-[var(--text-faint)] hover:text-[var(--text)] hover:bg-[var(--surface-muted)] rounded-lg cursor-pointer ${CLEAN_FOCUS_RING}`}
              >
                <AppIcon name="x" className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreateInv} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-6 space-y-3">
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)] block mb-1">
                  Nombre del activo
                </label>
                <PrivacyInput maskText
                  required
                  autoFocus
                  type="text"
                  value={invName}
                  onChange={(e) => setInvName(e.target.value)}
                  placeholder="Ej. Plazo fijo, Fondos, Bono..."
                  className="celestian-clean-field w-full p-2.5 text-xs rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)] font-medium"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-faint)] block mb-1">
                  Valor estimado
                </label>
                <PrivacyInput
                  required
                  type="number"
                  inputMode="decimal"
                  step="any"
                  value={invAmount}
                  onChange={(e) => setInvAmount(e.target.value)}
                  placeholder="0.00"
                  className="celestian-clean-field w-full p-2.5 text-xs font-bold tabular-nums rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-[var(--text)]"
                />
              </div>
              <button
                type="submit"
                className="w-full py-2.5 text-xs font-bold rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer shadow-xs active:scale-95 transition-all min-h-[44px]"
              >
                Guardar activo
              </button>
            </form>
          </div>
        </div>
      )}


    </div>
  );
};
