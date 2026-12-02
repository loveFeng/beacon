'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { actAddProvider, actDiscoverModels } from './actions';
import { LLM_VENDORS, LLM_VENDOR_KEYS } from '@/lib/constants';
import { inferModelKind, type ModelKind, type ProviderModelEntry } from '@/lib/llm/provider-models';

const KIND_LABEL: Record<ModelKind, { zh: string; en: string }> = {
  chat: { zh: '对话', en: 'Chat' },
  image: { zh: '生图', en: 'Image' },
  video: { zh: '视频', en: 'Video' },
  embedding: { zh: '向量', en: 'Embed' },
  unknown: { zh: '通用', en: 'Other' },
};

export function ProviderForm() {
  const { lang } = useI18n();
  const isEn = lang === 'en';
  const router = useRouter();
  const [pending, start] = useTransition();
  const [discovering, setDiscovering] = useState(false);
  const [msg, setMsg] = useState('');
  const [failed, setFailed] = useState(false);

  const [vendor, setVendor] = useState('magpie');
  const [label, setLabel] = useState('');
  const [baseUrl, setBaseUrl] = useState(LLM_VENDORS.magpie.baseUrl);
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState(LLM_VENDORS.magpie.model);
  const [models, setModels] = useState<ProviderModelEntry[]>([]);
  const [newModelInput, setNewModelInput] = useState('');

  const preset = LLM_VENDORS[vendor] ?? LLM_VENDORS.custom;

  function pickVendor(v: string) {
    const p = LLM_VENDORS[v] ?? LLM_VENDORS.custom;
    setVendor(v);
    setBaseUrl(p.baseUrl);
    setModel(p.model);
    setModels(p.model ? [{ id: p.model, kind: inferModelKind(p.model) }] : []);
    setMsg('');
    setFailed(false);
  }

  function addManualModel() {
    const raw = newModelInput.trim();
    if (!raw) return;
    const ids = raw.split(/[\n,，]+/).map((s) => s.trim()).filter(Boolean);
    setModels((prev) => {
      const next = [...prev];
      const seen = new Set(next.map((m) => m.id));
      for (const id of ids) {
        if (!seen.has(id)) {
          seen.add(id);
          next.push({ id, kind: inferModelKind(id) });
        }
      }
      return next;
    });
    if (!model.trim() && ids[0]) setModel(ids[0]);
    setNewModelInput('');
  }

  function removeModel(id: string) {
    setModels((prev) => {
      const next = prev.filter((m) => m.id !== id);
      if (model.trim() === id) {
        setModel(next[0]?.id ?? '');
      }
      return next;
    });
  }

  async function discover() {
    setMsg('');
    setFailed(false);
    setDiscovering(true);
    try {
      const r = await actDiscoverModels({ baseUrl, apiKey });
      if (!r.ok) {
        setFailed(true);
        setMsg(r.error);
      } else {
        setModels((prev) => {
          const seen = new Set(prev.map((m) => m.id));
          const merged = [...prev];
          for (const m of r.models) {
            if (!seen.has(m.id)) {
              seen.add(m.id);
              merged.push(m);
            }
          }
          return merged;
        });
        if (!model.trim() && r.models[0]) {
          const firstChat = r.models.find((m) => m.kind === 'chat') ?? r.models[0];
          setModel(firstChat.id);
        }
        setMsg(isEn ? `Discovered ${r.models.length} models` : `已拉取 ${r.models.length} 个模型`);
      }
    } catch (e) {
      setFailed(true);
      setMsg((e as Error).message.slice(0, 120));
    } finally {
      setDiscovering(false);
    }
  }

  function submit() {
    setMsg('');
    setFailed(false);
    const primary = model.trim() || models[0]?.id || '';
    const mergedModels = [...models];
    if (primary && !mergedModels.some((m) => m.id === primary)) {
      mergedModels.unshift({ id: primary, kind: inferModelKind(primary) });
    }
    start(async () => {
      const r = await actAddProvider({
        label: label.trim() || preset.name,
        vendor,
        baseUrl,
        apiKey,
        model: primary,
        models: mergedModels,
      });
      if (r.ok) {
        setMsg(isEn ? 'Channel added. You can now test or select any model across features.' : '已添加渠道，各功能中可直接选择该渠道下的任意模型');
        setLabel('');
        setApiKey('');
        setNewModelInput('');
        router.refresh();
        setTimeout(() => setMsg(''), 3500);
      } else {
        setFailed(true);
        setMsg(r.error ?? (isEn ? 'Failed to add channel' : '添加失败'));
      }
    });
  }

  const canSubmit = !pending && Boolean(baseUrl.trim()) && (Boolean(apiKey.trim()) || vendor === 'magpie') && Boolean(model.trim() || models.length > 0);

  return (
    <form className="stack" style={{ gap: 12 }} onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <div className="grid grid-2" style={{ gap: 12 }}>
        <div className="field">
          <label className="field-label">{isEn ? 'Provider Preset' : '供应商预设'}</label>
          <select className="select" value={vendor} onChange={(e) => pickVendor(e.target.value)}>
            {LLM_VENDOR_KEYS.map((v) => (
              <option key={v} value={v}>
                {LLM_VENDORS[v].name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="field-label">{isEn ? 'Channel Name (Custom Identifier)' : '渠道名称（自定义标识）'}</label>
          <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder={preset.name} />
        </div>
      </div>

      <div className="grid grid-2" style={{ gap: 12 }}>
        <div className="field">
          <label className="field-label">{isEn ? 'API Endpoint base_url (http/https editable)' : 'API 接口链接 base_url（支持 http / https 自由修改）'}</label>
          <input
            className="input mono"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder={vendor === 'magpie' ? 'http://127.0.0.1:3425/v1' : 'https://your-endpoint.example.com/v1'}
          />
        </div>
        <div className="field">
          <label className="field-label">
            {isEn ? 'API Key (Write-only, Encrypted)' : 'API Key（只写不读，入库即加密）'}
          </label>
          <input
            className="input mono"
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={vendor === 'magpie' ? (isEn ? 'Optional for local Magpie or enter token' : '本地 Magpie 可留空或填本地令牌') : 'sk-…'}
          />
        </div>
      </div>

      <div className="field">
        <div className="row-between wrap" style={{ gap: 8, marginBottom: 6 }}>
          <label className="field-label" style={{ margin: 0 }}>
            {isEn ? 'Associated Models (one URL + Key can bind multiple models)' : '关联模型（同一链接 + Key 下可关联多个模型，点击设为默认）'}
          </label>
          <button
            type="button"
            className="btn btn-sm"
            disabled={discovering || !baseUrl.trim()}
            onClick={discover}
          >
            {discovering ? (isEn ? 'Fetching…' : '拉取中…') : (isEn ? 'Fetch /models' : '从接口拉取模型')}
          </button>
        </div>

        <div className="grid grid-2" style={{ gap: 8 }}>
          <input
            className="input mono"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder={isEn ? 'Primary model ID (e.g. gpt-4o / deepseek-chat)' : '默认模型 ID（如 gpt-4o / deepseek-chat）'}
          />
          <div className="row" style={{ gap: 6 }}>
            <input
              className="input mono"
              value={newModelInput}
              onChange={(e) => setNewModelInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addManualModel();
                }
              }}
              placeholder={isEn ? 'Add more model IDs (comma separated)' : '追加更多模型 ID（逗号分隔）'}
            />
            <button type="button" className="btn btn-sm btn-ghost" onClick={addManualModel}>
              + {isEn ? 'Add' : '添加'}
            </button>
          </div>
        </div>

        {models.length > 0 && (
          <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
            {models.map((m) => {
              const isPrimary = model.trim() === m.id;
              const k = m.kind ?? inferModelKind(m.id, m.supportedEndpoints);
              const kLabel = isEn ? KIND_LABEL[k].en : KIND_LABEL[k].zh;
              return (
                <span
                  key={m.id}
                  className={`badge ${isPrimary ? 'badge-brand' : 'badge-gray'}`}
                  style={{ gap: 6, cursor: 'pointer', padding: '4px 8px' }}
                  onClick={() => setModel(m.id)}
                  title={isEn ? 'Click to set as default model for this channel' : '点击设为该渠道默认模型'}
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

      <div className="row" style={{ gap: 10 }}>
        <button type="submit" className="btn btn-primary btn-sm" disabled={!canSubmit}>
          {pending ? (isEn ? 'Adding…' : '添加中…') : (isEn ? 'Add Channel' : '添加渠道')}
        </button>
        {msg && <span className="small" style={{ color: failed ? 'var(--red)' : 'var(--green)' }}>{msg}</span>}
      </div>
    </form>
  );
}
