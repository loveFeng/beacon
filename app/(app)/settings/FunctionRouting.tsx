'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { actSetRouting } from './actions';
import { encodeModelChoice, type ProviderModelEntry } from '@/lib/llm/provider-models';

// 「按功能路由」那一栏的可操作版：每个功能一个下拉，可精确指定到某条渠道下的某个模型。

export type RoutableProvider = {
  id: string;
  label: string;
  vendor: string;
  status: string;
  model: string;
  models: ProviderModelEntry[];
};

export function FunctionRouting({
  fn,
  current,
  providers,
}: {
  fn: string;
  current: string;
  providers: RoutableProvider[];
}) {
  const { lang } = useI18n();
  const isEn = lang === 'en';
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState('');

  function set(value: string) {
    setErr('');
    start(async () => {
      const r = await actSetRouting(fn, value);
      if (!r.ok) setErr(r.error ?? (isEn ? 'Setup failed' : '设置失败'));
      router.refresh();
    });
  }

  if (providers.length === 0) {
    return (
      <span className="small muted">
        {isEn ? 'No channels available' : '还没有可选渠道'}
      </span>
    );
  }

  return (
    <span className="row" style={{ gap: 6, alignItems: 'center' }}>
      <select
        className="select"
        style={{ maxWidth: 260, fontSize: 12.5 }}
        value={current}
        disabled={pending}
        onChange={(e) => set(e.target.value)}
      >
        <option value="">{isEn ? 'Follow Default Channel' : '跟随默认渠道'}</option>
        {providers.map((p) => {
          const failedTag = p.status === 'failed' ? (isEn ? ' (Failed)' : '（连通失败）') : '';
          if (p.models.length <= 1) {
            return (
              <option key={p.id} value={p.id}>
                {p.label} · {p.models[0]?.id ?? p.model}
                {failedTag}
              </option>
            );
          }
          return (
            <optgroup key={p.id} label={`${p.label}${failedTag}`}>
              <option value={p.id}>
                {p.label}（{isEn ? 'Channel Default' : '渠道默认'}: {p.model}）
              </option>
              {p.models.map((m) => {
                const val = encodeModelChoice(p.id, m.id);
                return (
                  <option key={val} value={val}>
                    {p.label} · {m.label ? `${m.label} (${m.id})` : m.id}
                  </option>
                );
              })}
            </optgroup>
          );
        })}
      </select>
      {err && <span className="small" style={{ color: 'var(--red)' }}>{err}</span>}
    </span>
  );
}
