// 纯客户端安全的多模型数据结构与编解码工具（不引 Prisma / Redis / node:fs）。
// 一条渠道（一个 baseUrl + 一个 API Key）下可以关联多个模型，
// 在各个功能的模型选择器里编码为 `${providerId}::${modelId}`。

export type ModelKind = 'chat' | 'image' | 'video' | 'embedding' | 'unknown';

export type ProviderModelEntry = {
  id: string;
  label?: string;
  kind?: ModelKind;
  supportedEndpoints?: string[];
};

export type SelectableModel = {
  /** 选择器提交值：'auto' | 'platform' | providerId | `${providerId}::${modelId}` */
  id: string;
  label: string;
  /** 模型名（自动档没有具体模型，为 null） */
  model: string | null;
  kind: 'auto' | 'byok' | 'platform';
  /** 境外模型标示（仅展示参考，不做合规拦截） */
  overseas: boolean;
  /** 这一档在界面上的一句话说明 */
  note: string;
  /** 底层渠道 ID（多模型展开时多条共用同一个 providerId） */
  providerId?: string;
  /** 渠道名称 / 厂商 */
  vendor?: string;
  /** 模型能力分类：chat | image | video | embedding | unknown */
  modelKind?: ModelKind;
};

export const PROVIDER_MODEL_SEP = '::';

export function encodeModelChoice(providerId: string, modelId?: string | null): string {
  const pid = (providerId ?? '').trim();
  if (!pid || pid === 'auto' || pid === 'platform') return pid;
  const mid = (modelId ?? '').trim();
  return mid ? `${pid}${PROVIDER_MODEL_SEP}${mid}` : pid;
}

export function parseModelChoice(choice: string | null | undefined): {
  providerId: string;
  modelId: string | null;
} {
  const raw = (choice ?? '').trim();
  if (!raw) return { providerId: '', modelId: null };
  const idx = raw.indexOf(PROVIDER_MODEL_SEP);
  if (idx <= 0) return { providerId: raw, modelId: null };
  const providerId = raw.slice(0, idx).trim();
  const modelId = raw.slice(idx + PROVIDER_MODEL_SEP.length).trim();
  return { providerId, modelId: modelId || null };
}

export function inferModelKind(
  modelId: string,
  supportedEndpoints?: string[],
  rawKind?: string,
): ModelKind {
  const rk = (rawKind ?? '').trim().toLowerCase();
  if (rk === 'chat' || rk === 'image' || rk === 'video' || rk === 'embedding') {
    return rk;
  }
  if (Array.isArray(supportedEndpoints) && supportedEndpoints.length > 0) {
    const eps = supportedEndpoints.map((e) => e.toLowerCase());
    if (eps.some((e) => e.includes('video'))) return 'video';
    if (eps.some((e) => e.includes('image'))) return 'image';
    if (eps.some((e) => e.includes('embed'))) return 'embedding';
    if (eps.some((e) => e.includes('chat') || e.includes('responses') || e.includes('messages'))) return 'chat';
  }
  const m = (modelId ?? '').toLowerCase();
  if (!m) return 'unknown';
  if (/seedance|sora|veo|kling|runway|luma|pika|video|-i2v|-t2v/i.test(m)) return 'video';
  if (/seedream|seededit|dall-e|gpt-image|imagen|flux|midjourney|banana|image-?gen|即梦/i.test(m)) return 'image';
  if (/embed|bge-|text-embedding/i.test(m)) return 'embedding';
  return 'chat';
}

export function parseProviderModels(
  raw: string | null | undefined,
  fallbackModel?: string | null,
): ProviderModelEntry[] {
  const out: ProviderModelEntry[] = [];
  const seen = new Set<string>();

  const pushEntry = (entry: ProviderModelEntry) => {
    const id = (entry.id ?? '').trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    const label = entry.label?.trim() || undefined;
    const supportedEndpoints = Array.isArray(entry.supportedEndpoints)
      ? entry.supportedEndpoints.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : undefined;
    const kind = inferModelKind(id, supportedEndpoints, entry.kind);
    out.push({
      id,
      ...(label ? { label } : {}),
      kind,
      ...(supportedEndpoints && supportedEndpoints.length > 0 ? { supportedEndpoints } : {}),
    });
  };

  if (raw && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string') {
            pushEntry({ id: item });
          } else if (item && typeof item === 'object') {
            const obj = item as Record<string, unknown>;
            const id = typeof obj.id === 'string' ? obj.id : typeof obj.name === 'string' ? obj.name : '';
            if (id) {
              pushEntry({
                id,
                label: typeof obj.label === 'string' ? obj.label : typeof obj.magpie_label === 'string' ? obj.magpie_label : undefined,
                kind: typeof obj.kind === 'string' ? (obj.kind as ModelKind) : undefined,
                supportedEndpoints: Array.isArray(obj.supportedEndpoints)
                  ? (obj.supportedEndpoints as string[])
                  : Array.isArray(obj.supported_endpoint_types)
                    ? (obj.supported_endpoint_types as string[])
                    : undefined,
              });
            }
          }
        }
      }
    } catch {
      // ignore malformed JSON
    }
  }

  const fb = (fallbackModel ?? '').trim();
  if (fb && !seen.has(fb)) {
    pushEntry({ id: fb });
  }

  return out;
}

export function serializeProviderModels(
  entries: ProviderModelEntry[],
  primaryModel?: string | null,
): string {
  const out: ProviderModelEntry[] = [];
  const seen = new Set<string>();
  const add = (entry: ProviderModelEntry) => {
    const id = (entry.id ?? '').trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    const kind = inferModelKind(id, entry.supportedEndpoints, entry.kind);
    out.push({
      id,
      ...(entry.label?.trim() ? { label: entry.label.trim() } : {}),
      kind,
      ...(entry.supportedEndpoints?.length ? { supportedEndpoints: entry.supportedEndpoints } : {}),
    });
  };

  const primary = (primaryModel ?? '').trim();
  if (primary) {
    const match = entries.find((e) => e.id.trim() === primary);
    add(match ?? { id: primary });
  }
  for (const e of entries) add(e);
  return JSON.stringify(out);
}
