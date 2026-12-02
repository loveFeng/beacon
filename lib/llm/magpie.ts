import { inferModelKind, type ProviderModelEntry } from './provider-models';

// Magpie 与通用 OpenAI 兼容端点的模型发现 / 图像编辑 / 视频生成协议适配。
// 参考 open-super-agent commit 167787db6fcd5d140edb7c08594694dcf3fc2b7a：
//   1. GET /models 带上 X-Magpie-Drawers: 1 与 X-Magpie-Videomakers: 1，可同时拉出对话、绘图(drawer)与视频(videomaker)模型；
//   2. 图片带参考图时优先走 multipart POST /images/edits（不支持时回退 /images/generations）；
//   3. 支持 Magpie 异步 /videos 接口（POST /videos → GET /videos/:id → GET /videos/:id/content）。

export type DiscoverModelsResult =
  | { ok: true; models: ProviderModelEntry[] }
  | { ok: false; error: string };

function normalizeBase(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

export function modelsEndpointUrl(baseUrl: string): string {
  const b = normalizeBase(baseUrl);
  return b.endsWith('/models') ? b : `${b}/models`;
}

export async function discoverEndpointModels(opts: {
  baseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
}): Promise<DiscoverModelsResult> {
  const base = normalizeBase(opts.baseUrl);
  if (!base) return { ok: false, error: '请先填写接口链接（base_url）' };

  const headers: Record<string, string> = {
    'X-Magpie-Drawers': '1',
    'X-Magpie-Videomakers': '1',
  };
  const key = (opts.apiKey ?? '').trim();
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }

  try {
    const res = await fetch(modelsEndpointUrl(base), {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      return { ok: false, error: `拉取模型列表失败 ${res.status}: ${detail.slice(0, 160)}` };
    }
    const json = (await res.json()) as unknown;
    const rawList: unknown[] = Array.isArray(json)
      ? json
      : Array.isArray((json as { data?: unknown[] })?.data)
        ? ((json as { data: unknown[] }).data)
        : Array.isArray((json as { models?: unknown[] })?.models)
          ? ((json as { models: unknown[] }).models)
          : [];

    const models: ProviderModelEntry[] = [];
    const seen = new Set<string>();
    for (const item of rawList) {
      if (typeof item === 'string') {
        const id = item.trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        models.push({ id, kind: inferModelKind(id) });
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const id = String(obj.id ?? obj.name ?? '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const label = typeof obj.magpie_label === 'string'
        ? obj.magpie_label.trim()
        : typeof obj.label === 'string'
          ? obj.label.trim()
          : undefined;
      const supportedEndpoints = Array.isArray(obj.supported_endpoint_types)
        ? obj.supported_endpoint_types.filter((x): x is string => typeof x === 'string')
        : Array.isArray(obj.supportedEndpoints)
          ? obj.supportedEndpoints.filter((x): x is string => typeof x === 'string')
          : undefined;
      const rawKind = typeof obj.kind === 'string'
        ? obj.kind
        : typeof obj.type === 'string'
          ? obj.type
          : undefined;
      models.push({
        id,
        ...(label ? { label } : {}),
        kind: inferModelKind(id, supportedEndpoints, rawKind),
        ...(supportedEndpoints && supportedEndpoints.length > 0 ? { supportedEndpoints } : {}),
      });
    }
    if (models.length === 0) {
      return { ok: false, error: '接口返回成功，但模型列表为空，可手动添加模型名' };
    }
    return { ok: true, models };
  } catch (e) {
    return { ok: false, error: `拉取模型列表失败: ${(e as Error).message.slice(0, 160)}` };
  }
}

export function editsUrl(baseUrl: string): string {
  const b = normalizeBase(baseUrl);
  return b.endsWith('/images/edits') ? b : `${b}/images/edits`;
}

export function parseDataUri(uri: string): { bytes: Uint8Array; mime: string } | null {
  const m = /^data:([^;,]+)?(?:;base64)?,(.*)$/i.exec(uri.trim());
  if (!m) return null;
  const mime = (m[1] || 'image/png').toLowerCase();
  try {
    return { bytes: new Uint8Array(Buffer.from(m[2], 'base64')), mime };
  } catch {
    return null;
  }
}

export function extFromMime(mime: string): string {
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  if (mime.includes('webp')) return 'webp';
  return 'png';
}

/**
 * 构造 /images/edits 的 multipart/form-data 请求体，用于带参考图的 Magpie / OpenAI-compatible 图像编辑。
 */
export async function buildImageEditsFormData(opts: {
  model: string;
  prompt: string;
  size?: string;
  referenceImages: string[];
  allowFetchUrl?: (url: string) => boolean;
}): Promise<FormData | null> {
  const form = new FormData();
  form.append('model', opts.model);
  form.append('prompt', opts.prompt);
  form.append('response_format', 'b64_json');
  if (opts.size) form.append('size', opts.size);

  let attached = 0;
  for (let i = 0; i < opts.referenceImages.length; i++) {
    const ref = opts.referenceImages[i];
    const parsed = parseDataUri(ref);
    if (parsed && parsed.bytes.byteLength > 0) {
      const ext = extFromMime(parsed.mime);
      form.append('image', new Blob([Buffer.from(parsed.bytes)], { type: parsed.mime }), `ref-${i}.${ext}`);
      attached++;
      continue;
    }
    if (opts.allowFetchUrl?.(ref)) {
      try {
        const r = await fetch(ref, { signal: AbortSignal.timeout(20_000) });
        if (r.ok) {
          const mime = r.headers.get('content-type')?.split(';')[0].trim() || 'image/png';
          const buf = new Uint8Array(await r.arrayBuffer());
          if (buf.byteLength > 0) {
            form.append('image', new Blob([Buffer.from(buf)], { type: mime }), `ref-${i}.${extFromMime(mime)}`);
            attached++;
          }
        }
      } catch {
        // ignore broken reference image URL
      }
    }
  }
  return attached > 0 ? form : null;
}

export type MagpieVideoJob = {
  id: string;
  status: string;
  progress?: number;
  error?: string;
};

export async function createMagpieVideo(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  seconds?: number | string;
  size?: string;
  timeoutMs?: number;
}): Promise<MagpieVideoJob> {
  const base = normalizeBase(opts.baseUrl);
  const res = await fetch(`${base}/videos`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${opts.apiKey}`,
    },
    body: JSON.stringify({
      model: opts.model,
      prompt: opts.prompt,
      ...(opts.seconds !== undefined ? { seconds: String(opts.seconds) } : {}),
      ...(opts.size ? { size: opts.size } : {}),
    }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Magpie 视频创建失败 ${res.status}: ${detail.slice(0, 180)}`);
  }
  return (await res.json()) as MagpieVideoJob;
}

export async function getMagpieVideoStatus(opts: {
  baseUrl: string;
  apiKey: string;
  videoId: string;
  timeoutMs?: number;
}): Promise<MagpieVideoJob> {
  const base = normalizeBase(opts.baseUrl);
  const res = await fetch(`${base}/videos/${encodeURIComponent(opts.videoId)}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${opts.apiKey}` },
    signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Magpie 视频状态查询失败 ${res.status}: ${detail.slice(0, 180)}`);
  }
  return (await res.json()) as MagpieVideoJob;
}

export async function fetchMagpieVideoContent(opts: {
  baseUrl: string;
  apiKey: string;
  videoId: string;
  timeoutMs?: number;
}): Promise<{ bytes: Uint8Array; mime: string }> {
  const base = normalizeBase(opts.baseUrl);
  const res = await fetch(`${base}/videos/${encodeURIComponent(opts.videoId)}/content`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${opts.apiKey}` },
    signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Magpie 视频内容拉取失败 ${res.status}: ${detail.slice(0, 180)}`);
  }
  const mime = res.headers.get('content-type')?.split(';')[0].trim() || 'video/mp4';
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { bytes, mime };
}
