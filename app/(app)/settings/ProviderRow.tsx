'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import {
  actTestProvider,
  actDeleteProvider,
  actSetDefault,
  actUpdateProvider,
  actDiscoverModels,
} from './actions';
import { inferModelKind, type ModelKind, type ProviderModelEntry } from '@/lib/llm/provider-models';

const KIND_LABEL: Record<ModelKind, { zh: string; en: string }> = {
  chat: { zh: '对话', en: 'Chat' },
  image: { zh: '生图', en: 'Image' },
  video: { zh: '视频', en: 'Video' },
  embedding: { zh: '向量', en: 'Embed' },
  unknown: { zh: '通用', en: 'Other' },
};

// 单个 BYOK 渠道的操作条：连通性测试 / 编辑与模型管理 / 设为默认 / 删除。
export function ProviderRow({
  id,
  label,
  vendor,
  baseUrl,
  model,
  models,
  isDefault,
}: {
  id: string;
  label: string;
  vendor: string;
  baseUrl: string;
  model: string;
  models: ProviderModelEntry[];
  isDefault: boolean;
}) {
  const { lang } = useI18n();
  const isEn = lang === 'en';
  const router = useRouter();
  const [pending, start] = useTransition();
  const [discovering, setDiscovering] = useState(false);
  const [msg, setMsg] = useState('');
  const [editing, setEditing] = useState(false);

  const [editLabel, setEditLabel] = useState(label);
  const [editBaseUrl, setEditBaseUrl] = useState(baseUrl);
  const [editApiKey, setEditApiKey] = useState('');
  const [editModel, setEditModel] = useState(model);
  const [editModels, setEditModels] = useState<ProviderModelEntry[]>(models);
  const [newModelInput, setNewModelInput] = useState('');

  const isChatgpt = vendor === 'chatgpt';

  function run(fn: () => Promise<{ ok?: boolean; status?: string; detail?: string; error?: string }>, op: string, confirm?: string) {
    if (confirm && !window.confirm(confirm)) return;
    setMsg('');
    start(async () => {
      try {
        const r = await fn();
        if (op === 'test') {
          setMsg(
            r.status === 'ok'
              ? r.detail
                ? r.detail
                : (isEn ? 'Connected successfully' : '连通正常')
              : (isEn ? `Connection failed${r.detail ? ': ' + r.detail : ''}` : `连通失败${r.detail ? '：' + r.detail : ''}`),
          );
        } else if (r.ok === false && r.error) {
          setMsg(r.error);
        } else {
          setMsg(isEn ? 'Completed' : '已保存');
        }
        router.refresh();
      } catch (e) {
        setMsg((isEn ? 'Network error: ' : '网络错误：') + (e as Error).message.slice(0, 60));
      }
      setTimeout(() => setMsg(''), 8000);
    });
  }

  function addManualModels() {
    const ids = newModelInput
      .split(/[\n,，]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!ids.length) return;
    setEditModels((prev) => {
      const next = [...prev];
      const seen = new Set(next.map((m) => m.id));
      for (const mId of ids) {
        if (!seen.has(mId)) {
          seen.add(mId);
          next.push({ id: mId, kind: inferModelKind(mId) });
        }
      }
      return next;
    });
    if (!editModel.trim() && ids[0]) setEditModel(ids[0]);
    setNewModelInput('');
  }

  function removeModel(mId: string) {
    setEditModels((prev) => {
      const next = prev.filter((m) => m.id !== mId);
      if (editModel.trim() === mId) setEditModel(next[0]?.id ?? '');
      return next;
    });
  }

  async function discover() {
    setMsg('');
    setDiscovering(true);
    try {
      const r = await actDiscoverModels({
        baseUrl: editBaseUrl,
        apiKey: editApiKey || undefined,
        providerId: id,
      });
      if (!r.ok) {
        setMsg(r.error);
      } else {
        setEditModels((prev) => {
          const next = [...prev];
          const seen = new Set(next.map((m) => m.id));
          for (const m of r.models) {
            if (!seen.has(m.id)) {
              seen.add(m.id);
              next.push(m);
            }
          }
          return next;
        });
        if (!editModel.trim() && r.models[0]) setEditModel(r.models[0].id);
        setMsg(isEn ? `Fetched ${r.models.length} models (remember to Save)` : `拉取到 ${r.models.length} 个模型，点「保存配置」生效`);
      }
    } catch (e) {
      setMsg((e as Error).message.slice(0, 80));
    } finally {
      setDiscovering(false);
    }
  }

  function saveEdit() {
    const primary = editModel.trim() || editModels[0]?.id || '';
    const merged = [...editModels];
    if (primary && !merged.some((m) => m.id === primary)) {
      merged.unshift({ id: primary, kind: inferModelKind(primary) });
    }
    run(
      async () => {
        const res = await actUpdateProvider({
          id,
          label: editLabel,
          baseUrl: isChatgpt ? undefined : editBaseUrl,
          apiKey: isChatgpt ? undefined : editApiKey || undefined,
          model: primary,
          models: merged,
        });
        if (res.ok) {
          setEditing(false);
          setEditApiKey('');
        }
        return res;
      },
      'save',
    );
  }

  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
        <button className="btn btn-sm" disabled={pending} onClick={() => run(() => actTestProvider(id), 'test')}>
          {pending ? (isEn ? 'Testing…' : '测试中…') : (isEn ? 'Test Connection' : '连通性测试')}
        </button>
        {!isChatgpt && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={pending}
            onClick={() => {
              if (!editing) {
                setEditLabel(label);
                setEditBaseUrl(baseUrl);
                setEditModel(model);
                setEditModels(models);
              }
              setEditing((v) => !v);
            }}
          >
            {editing ? (isEn ? 'Cancel Edit' : '收起编辑') : (isEn ? 'Edit & Models' : '编辑 / 管理模型')}
          </button>
        )}
        {!isDefault && (
          <button className="btn btn-sm btn-ghost" disabled={pending} onClick={() => run(() => actSetDefault(id), 'default')}>
            {isEn ? 'Set as Default' : '设为默认'}
          </button>
        )}
        <button
          className="btn btn-sm btn-ghost"
          disabled={pending}
          onClick={() => run(() => actDeleteProvider(id), 'delete', isEn ? 'Are you sure you want to delete this channel? This action cannot be undone.' : '确认删除该渠道？此操作不可撤销。')}
          style={{ color: 'var(--red)' }}
        >
          {isEn ? 'Delete' : '删除'}
        </button>
        {msg && <span className="small muted">{msg}</span>}
      </div>

      {editing && !isChatgpt && (
        <div className="stack" style={{ gap: 10, padding: 12, borderRadius: 8, background: 'var(--surface)', border: '1px solid var(--border)' }}>
          <div className="grid grid-2" style={{ gap: 10 }}>
            <div className="field">
              <label className="field-label">{isEn ? 'Channel Name' : '渠道名称'}</label>
              <input className="input" value={editLabel} onChange={(e) => setEditLabel(e.target.value)} />
            </div>
            <div className="field">
              <label className="field-label">{isEn ? 'API Endpoint base_url' : '接口链接 base_url'}</label>
              <input className="input mono" value={editBaseUrl} onChange={(e) => setEditBaseUrl(e.target.value)} />
            </div>
          </div>

          <div className="grid grid-2" style={{ gap: 10 }}>
            <div className="field">
              <label className="field-label">{isEn ? 'New API Key (leave blank to keep)' : '更新 API Key（留空保持不变）'}</label>
              <input
                className="input mono"
                type="password"
                autoComplete="off"
                value={editApiKey}
                onChange={(e) => setEditApiKey(e.target.value)}
                placeholder={isEn ? 'Leave blank to keep existing key' : '留空沿用当前已存 Key'}
              />
            </div>
            <div className="field">
              <label className="field-label">{isEn ? 'Default Model ID' : '默认模型 ID'}</label>
              <input className="input mono" value={editModel} onChange={(e) => setEditModel(e.target.value)} />
            </div>
          </div>

          <div className="field">
            <div className="row-between wrap" style={{ gap: 8, marginBottom: 6 }}>
              <label className="field-label" style={{ margin: 0 }}>
                {isEn ? 'Channel Models (click chip to set default)' : '该链接下的模型列表（点击设为默认）'}
              </label>
              <button type="button" className="btn btn-sm" disabled={discovering || pending} onClick={discover}>
                {discovering ? (isEn ? 'Fetching…' : '拉取中…') : (isEn ? 'Sync /models' : '从接口同步模型')}
              </button>
            </div>
            <div className="row" style={{ gap: 6 }}>
              <input
                className="input mono"
                value={newModelInput}
                onChange={(e) => setNewModelInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addManualModels();
                  }
                }}
                placeholder={isEn ? 'Add model IDs (comma separated)' : '输入模型 ID 追加（逗号分隔）'}
              />
              <button type="button" className="btn btn-sm btn-ghost" onClick={addManualModels}>
                + {isEn ? 'Add' : '添加'}
              </button>
            </div>

            {editModels.length > 0 && (
              <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                {editModels.map((m) => {
                  const isPrimary = editModel.trim() === m.id;
                  const k = m.kind ?? inferModelKind(m.id, m.supportedEndpoints);
                  const kLabel = isEn ? KIND_LABEL[k].en : KIND_LABEL[k].zh;
                  return (
                    <span
                      key={m.id}
                      className={`badge ${isPrimary ? 'badge-brand' : 'badge-gray'}`}
                      style={{ gap: 6, cursor: 'pointer', padding: '4px 8px' }}
                      onClick={() => setEditModel(m.id)}
                    >
                      <span className="mono">{m.label ? `${m.label} · ${m.id}` : m.id}</span>
                      <span style={{ opacity: 0.75, fontSize: 11 }}>[{kLabel}]</span>
                      {isPrimary && <span style={{ fontSize: 11 }}>{isEn ? 'Default' : '默认'}</span>}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeModel(m.id);
                        }}
                        aria-label={`remove ${m.id}`}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, color: 'inherit', fontWeight: 700 }}
                      >
                        ×
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
          </div>

          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn btn-primary btn-sm" disabled={pending} onClick={saveEdit}>
              {pending ? (isEn ? 'Saving…' : '保存中…') : (isEn ? 'Save Changes' : '保存配置')}
            </button>
            <button type="button" className="btn btn-sm btn-ghost" disabled={pending} onClick={() => setEditing(false)}>
              {isEn ? 'Cancel' : '取消'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
