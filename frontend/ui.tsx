import { monthLabel, moveMonth, validMonth } from './data';
import type { Month, Entry } from './types';
import type { ReactNode } from 'react';
import { LoadingIndicator } from './components/arc/LoadingIndicator';

export function Icon({ name }: { name: string }) { return <i className={`bi bi-${name}`} aria-hidden="true" />; }

export function MonthSwitcher({ value, onChange, label = '表示月', variant = 'mobile', annual = false }: { value: Month; onChange: (month: Month) => void; label?: string; annual?: boolean; variant?: 'mobile' | 'desktop' | 'staff' }) {
  const previous = moveMonth(value, annual ? -12 : -1);
  const next = moveMonth(value, annual ? 12 : 1);
  const back = annual ? '前年' : '前月';
  const forward = annual ? '翌年' : '次月';
  return <div className={variant === 'desktop' ? 'month-switcher' : variant === 'staff' ? 'staff-month-switcher' : 'mobile-month-switcher'} role="group" aria-label={label}>
    <button type="button" className="month-switch-btn" aria-label={back} title={back} disabled={!validMonth(previous)} onClick={() => onChange(previous)}><Icon name="chevron-left" /></button>
    {variant === 'staff' ? <span aria-live="polite">{monthLabel(value)}</span> : variant === 'mobile' ? <h1 aria-live="polite">{annual ? value.year + '年' : monthLabel(value)}</h1> : null}
    <button type="button" className="month-switch-btn" aria-label={forward} title={forward} disabled={!validMonth(next)} onClick={() => onChange(next)}><Icon name="chevron-right" /></button>
  </div>;
}
export function Empty({ children }: { children: ReactNode }) { return <div className="empty-state"><div className="empty-state-icon"><Icon name="calendar-x" /></div><p>{children}</p></div>; }
export function Loading({ label = '読み込み中…' }: { label?: string }) { return <div className="loading-placeholder"><LoadingIndicator label={label} /></div>; }
export function StartupLoading({ label = '画面を読み込み中' }: { label?: string }) { return <div className="startup-loading"><LoadingIndicator label={label} /></div>; }

interface ResultState { error: Error | null; isFetching: boolean; data?: Entry<unknown>; value?: unknown; revoked?: boolean; refetch: () => unknown }
export function Result({ state, children, label = '読み込み中…' }: { state: ResultState; children: ReactNode; label?: string }) {
  if (state.revoked) return <Empty>このスタッフは現在の表示対象に含まれていません</Empty>;
  if (!state.value && !state.error) return <Loading label={label} />;
  return <>
    {state.error ? <p className="data-update-status" role="status">{state.value ? '更新できませんでした。' : state.error.message || 'データを取得できませんでした'}{state.value && state.data ? ` 最終取得：${new Date(state.data.fetchedAt).toLocaleString('ja-JP')}` : ''}<button type="button" onClick={() => state.refetch()} disabled={state.isFetching}>再試行</button></p> : null}
    <div className="result-region" aria-busy={state.isFetching}>
      {state.isFetching && state.value && !state.error ? <span role="status" aria-label="更新中" /> : null}
      {children}
    </div>
  </>;
}
