import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { prisma } from '@/lib/db';
import { encryptKey } from '@/lib/crypto';
import {
  encodeModelChoice,
  parseModelChoice,
  inferModelKind,
  parseProviderModels,
  serializeProviderModels,
} from '@/lib/llm/provider-models';
import {
  discoverEndpointModels,
  editsUrl,
  createMagpieVideo,
  getMagpieVideoStatus,
  fetchMagpieVideoContent,
} from '@/lib/llm/magpie';
import { listSelectableModels, normalizeProviderChoice, providerLabel } from '@/lib/llm/selectable';
import { llmComplete, llmVision, llmVideo } from '@/lib/llm/gateway';
import { llmImage, imageConfigured, safeRemoteImageUrl } from '@/lib/llm/image';
import { analyzeVideo } from '@/lib/video/analyze';

const PNG_B64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString('base64');

const OLD_ENV = { ...process.env };

beforeEach(async () => {
  await prisma.inspirationItem.deleteMany();
  await prisma.creatorAccount.deleteMany();
  await prisma.workspace.deleteMany();
  await prisma.modelProvider.deleteMany();
  await prisma.llmCallLog.deleteMany();
  await prisma.tenant.deleteMany();
  delete process.env.BEACON_IMAGE_LLM_MODEL;
  delete process.env.BEACON_IMAGE_LLM_API_KEY;
  delete process.env.BEACON_IMAGE_LLM_BASE_URL;
  delete process.env.BEACON_QUOTA_ENABLED;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...OLD_ENV };
});

describe('provider-models 纯函数', () => {
  it('encodeModelChoice / parseModelChoice 往返一致并兼容裸 providerId', () => {
    const choice = encodeModelChoice('prov_1', 'gpt-4o');
    expect(choice).toBe('prov_1::gpt-4o');
    expect(parseModelChoice(choice)).toEqual({ providerId: 'prov_1', modelId: 'gpt-4o' });
    expect(parseModelChoice('prov_1')).toEqual({ providerId: 'prov_1', modelId: null });
    expect(parseModelChoice('auto')).toEqual({ providerId: 'auto', modelId: null });
  });

  it('inferModelKind 正确识别 image / video / chat', () => {
    expect(inferModelKind('dall-e-3')).toBe('image');
    expect(inferModelKind('doubao-seedream-4-5')).toBe('image');
    expect(inferModelKind('sora-2')).toBe('video');
    expect(inferModelKind('doubao-seedance-1-0')).toBe('video');
    expect(inferModelKind('claude-sonnet-4-5')).toBe('chat');
  });

  it('parseProviderModels / serializeProviderModels 兼容字符串数组与对象数组', () => {
    const raw = serializeProviderModels([
      { id: 'gpt-4o' },
      { id: 'dall-e-3' },
      { id: 'custom-v', kind: 'video', label: 'MyVideo' },
    ]);
    expect(parseProviderModels(raw)).toEqual([
      { id: 'gpt-4o', kind: 'chat' },
      { id: 'dall-e-3', kind: 'image' },
      { id: 'custom-v', kind: 'video', label: 'MyVideo' },
    ]);
    // 兼容历史字符串数组 JSON
    expect(parseProviderModels(JSON.stringify(['gpt-4o', 'dall-e-3']))).toEqual([
      { id: 'gpt-4o', kind: 'chat' },
      { id: 'dall-e-3', kind: 'image' },
    ]);
  });
});

describe('Magpie 协议适配', () => {
  it('discoverEndpointModels 携带 X-Magpie-Drawers/Videomakers 头并解析 label 与 kind', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          data: [
            { id: 'claude-sonnet-4-5', magpie_label: 'Claude Sonnet', supported_endpoint_types: ['anthropic', 'openai'] },
            { id: 'flux-1', magpie_label: 'Flux Drawer', kind: 'image' },
            { id: 'sora-2', magpie_label: 'Sora Video', kind: 'video' },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const r = await discoverEndpointModels({ baseUrl: 'http://127.0.0.1:3425/v1/', apiKey: 'magpie-key' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.models).toEqual([
      { id: 'claude-sonnet-4-5', label: 'Claude Sonnet', kind: 'chat', supportedEndpoints: ['anthropic', 'openai'] },
      { id: 'flux-1', label: 'Flux Drawer', kind: 'image' },
      { id: 'sora-2', label: 'Sora Video', kind: 'video' },
    ]);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:3425/v1/models');
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Magpie-Drawers']).toBe('1');
    expect(headers['X-Magpie-Videomakers']).toBe('1');
    expect(headers.Authorization).toBe('Bearer magpie-key');
  });

  it('Magpie 异步视频接口 create / status / content 构造正确请求', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'vid_1', status: 'queued' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'vid_1', status: 'completed', progress: 100 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([0x00, 0x00, 0x00, 0x18]), { status: 200, headers: { 'Content-Type': 'video/mp4' } }));
    vi.stubGlobal('fetch', fetchMock);

    const created = await createMagpieVideo({
      baseUrl: 'http://127.0.0.1:3425/v1',
      apiKey: 'k',
      model: 'sora-2',
      prompt: 'test video',
      seconds: 4,
      size: '1280x720',
    });
    expect(created).toEqual({ id: 'vid_1', status: 'queued' });

    const status = await getMagpieVideoStatus({
      baseUrl: 'http://127.0.0.1:3425/v1',
      apiKey: 'k',
      videoId: 'vid_1',
    });
    expect(status.status).toBe('completed');

    const content = await fetchMagpieVideoContent({
      baseUrl: 'http://127.0.0.1:3425/v1',
      apiKey: 'k',
      videoId: 'vid_1',
    });
    expect(content.mime).toBe('video/mp4');
    expect(content.bytes.length).toBe(4);
  });
});

describe('多模型选择、网关路由与跨功能直连', () => {
  it('listSelectableModels 展开同一渠道下的多个模型并支持 providerId::modelId 标签与归一化', async () => {
    const t = await prisma.tenant.create({ data: { name: 't', plan: 'free' } });
    const p = await prisma.modelProvider.create({
      data: {
        tenantId: t.id,
        label: 'Magpie 网关',
        vendor: 'magpie',
        region: 'cn',
        baseUrl: 'http://127.0.0.1:3425/v1',
        apiKeyEnc: encryptKey('sk-magpie'),
        model: 'gpt-4o',
        models: serializeProviderModels([{ id: 'gpt-4o' }, { id: 'dall-e-3' }, { id: 'sora-2' }]),
        isDefault: true,
        status: 'ok',
      },
    });

    const all = await listSelectableModels(t.id, 'zh');
    const ids = all.map((m) => m.id);
    expect(ids).toContain('auto');
    expect(ids).toContain(`${p.id}::gpt-4o`);
    expect(ids).toContain(`${p.id}::dall-e-3`);
    expect(ids).toContain(`${p.id}::sora-2`);

    const imgSorted = await listSelectableModels(t.id, 'zh', { kind: 'image' });
    const firstNonAuto = imgSorted.filter((m) => m.id !== 'auto')[0];
    expect(firstNonAuto.id).toBe(`${p.id}::dall-e-3`);

    const choice = encodeModelChoice(p.id, 'dall-e-3');
    expect(await normalizeProviderChoice(t.id, choice)).toEqual({ ok: true, providerId: choice });
    expect(await providerLabel(t.id, choice, 'zh')).toContain('dall-e-3');
  });

  it('llmComplete / llmVision 支持 providerId::modelId 且不受 free 套餐海外限制', async () => {
    const t = await prisma.tenant.create({ data: { name: 't', plan: 'free' } });
    const p = await prisma.modelProvider.create({
      data: {
        tenantId: t.id,
        label: 'OpenAI Relay',
        vendor: 'openai',
        region: 'overseas',
        baseUrl: 'http://127.0.0.1:3425/v1',
        apiKeyEnc: encryptKey('sk-relay'),
        model: 'gpt-4o-mini',
        models: serializeProviderModels([{ id: 'gpt-4o-mini' }, { id: 'claude-sonnet-4-5' }, { id: 'gpt-4o' }]),
        isDefault: true,
        status: 'ok',
      },
    });

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}'));
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: `ok:${payload.model}` } }],
          usage: { prompt_tokens: 5, completion_tokens: 3 },
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const r1 = await llmComplete(t.id, 'chat', [{ role: 'user', content: 'hi' }], {
      providerId: encodeModelChoice(p.id, 'claude-sonnet-4-5'),
    });
    expect(r1.mocked).toBe(false);
    expect(r1.model).toBe('claude-sonnet-4-5');
    expect(r1.text).toBe('ok:claude-sonnet-4-5');

    const r2 = await llmVision(
      t.id,
      [{ role: 'user', content: [{ type: 'text', text: 'look' }] }],
      { providerId: encodeModelChoice(p.id, 'gpt-4o') },
    );
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.model).toBe('gpt-4o');
    }
  });

  it('llmImage 在 Magpie 渠道下支持 providerId::modelId、/images/edits 参考图 multipart 与 404 回落', async () => {
    const t = await prisma.tenant.create({ data: { name: 't', plan: 'free' } });
    const p = await prisma.modelProvider.create({
      data: {
        tenantId: t.id,
        label: 'Magpie',
        vendor: 'magpie',
        region: 'cn',
        baseUrl: 'http://127.0.0.1:3425/v1',
        apiKeyEnc: encryptKey('sk-m'),
        model: 'gpt-4o',
        models: serializeProviderModels([{ id: 'gpt-4o' }, { id: 'flux-pro' }]),
        isDefault: true,
        status: 'ok',
      },
    });

    // 自动探测出 magpie 下的 image 模型
    expect(await imageConfigured(t.id)).toBe(true);
    expect(editsUrl('http://127.0.0.1:3425/v1')).toBe('http://127.0.0.1:3425/v1/images/edits');
    expect(safeRemoteImageUrl('http://127.0.0.1:3425/files/out.png', 'http://127.0.0.1:3425/v1')).toBe(true);
    expect(safeRemoteImageUrl('http://127.0.0.1:6379/secret', 'http://127.0.0.1:3425/v1')).toBe(false);

    // 1) 带参考图先试 /images/edits (multipart)，若返回 404 再自动回落 /images/generations
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ url: 'http://127.0.0.1:3425/files/out.png' }] }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(Buffer.from(PNG_B64, 'base64'), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const imgRes = await llmImage(
      t.id,
      {
        prompt: 'draw cat',
        size: '1024x1024',
        referenceImages: [`data:image/png;base64,${PNG_B64}`],
      },
      { providerId: encodeModelChoice(p.id, 'flux-pro') },
    );

    expect(imgRes.ok).toBe(true);
    if (!imgRes.ok) return;
    expect(imgRes.model).toBe('flux-pro');
    expect(imgRes.images[0].mime).toBe('image/png');
    expect(String(fetchMock.mock.calls[0][0])).toBe('http://127.0.0.1:3425/v1/images/edits');
    expect(fetchMock.mock.calls[0][1]?.body).toBeInstanceOf(FormData);
    expect(String(fetchMock.mock.calls[1][0])).toBe('http://127.0.0.1:3425/v1/images/generations');
    const genBody = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(genBody.model).toBe('flux-pro');
    expect(fetchMock.mock.calls[2][0]).toBe('http://127.0.0.1:3425/files/out.png');
  });

  it('llmVideo 与 analyzeVideo 支持任意渠道与 providerId::modelId', async () => {
    const t = await prisma.tenant.create({ data: { name: 't', plan: 'free' } });
    const ws = await prisma.workspace.create({ data: { tenantId: t.id, name: 'ws' } });
    const p = await prisma.modelProvider.create({
      data: {
        tenantId: t.id,
        label: 'Magpie',
        vendor: 'magpie',
        region: 'cn',
        baseUrl: 'http://127.0.0.1:3425/v1',
        apiKeyEnc: encryptKey('sk-m'),
        model: 'gpt-4o',
        models: serializeProviderModels([{ id: 'gpt-4o' }, { id: 'gemini-2.5-pro' }]),
        isDefault: true,
        status: 'ok',
      },
    });

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}'));
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: `analyzed:${payload.model}`,
                  hook: 'opening hook',
                  beats: [{ at: '0:00-0:03', what: 'scene 1' }],
                  points: ['point 1'],
                  uncertain: [],
                  takeaway: 'takeaway',
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const vRes = await llmVideo(
      t.id,
      {
        system: { role: 'system', content: 'sys' },
        source: { kind: 'url', url: 'https://cdn.example.com/v.mp4' },
        facts: 'facts',
      },
      { providerId: encodeModelChoice(p.id, 'gemini-2.5-pro') },
    );
    expect(vRes.ok).toBe(true);
    if (vRes.ok) expect(vRes.model).toBe('gemini-2.5-pro');

    const aRes = await analyzeVideo({
      workspaceId: ws.id,
      source: { kind: 'url', url: 'https://cdn.example.com/v.mp4' },
      providerId: encodeModelChoice(p.id, 'gemini-2.5-pro'),
    });
    expect(aRes.ok).toBe(true);
    if (aRes.ok) {
      expect(aRes.model).toBe('gemini-2.5-pro');
      expect(aRes.summary).toBe('analyzed:gemini-2.5-pro');
    }
  });
});
