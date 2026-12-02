import { describe, it, expect, beforeEach, vi } from 'vitest';
import { prisma } from '@/lib/db';
import { checkVendorEndpoint, LLM_VENDORS, canUseOverseas } from '@/lib/constants';
import { encodeModelChoice, parseProviderModels, type ProviderModelEntry } from '@/lib/llm/provider-models';

const session = { memberId: 'm1', tenantId: '', workspaceId: 'w1', accountId: 'a1', memberName: '张三', role: 'owner', plan: 'free' };
vi.mock('@/lib/session', () => ({ getSession: async () => session, getSessionOrNull: async () => session }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

const { actAddProvider, actUpdateProvider, actSetRouting } = await import('@/app/(app)/settings/actions');

const DS = 'https://api.deepseek.com';

beforeEach(async () => {
  await prisma.modelProvider.deleteMany();
  const t = await prisma.tenant.create({ data: { name: '测试租户', plan: 'free' } });
  session.tenantId = t.id;
  session.plan = 'free';
});

function toEntries(models?: (string | ProviderModelEntry)[]): ProviderModelEntry[] | undefined {
  return models?.map((m) => (typeof m === 'string' ? { id: m } : m));
}

function add(
  over: Partial<{
    label: string;
    vendor: string;
    baseUrl: string;
    model: string;
    models: (string | ProviderModelEntry)[];
  }> = {},
) {
  return actAddProvider({
    label: over.label ?? '渠道',
    vendor: over.vendor ?? 'deepseek',
    baseUrl: over.baseUrl ?? DS,
    apiKey: 'sk-test-123',
    model: over.model ?? 'deepseek-chat',
    models: toEntries(over.models),
  });
}

describe('端点开放与 URL 形态校验（支持 http/https/本地代理/自定义端口）', () => {
  for (const [key, v] of Object.entries(LLM_VENDORS)) {
    if (v.customEndpoint) continue;
    it(`${key} 默认端点通过`, () => {
      expect(checkVendorEndpoint(key, v.baseUrl)).toEqual({ ok: true, vendor: v });
    });
  }

  it('允许 http:// 本地与局域网地址（例如 Magpie / Ollama / 内网代理）', () => {
    const urls = [
      ['magpie', 'http://127.0.0.1:3425/v1/'],
      ['custom', 'http://localhost:11434/v1'],
      ['openai', 'http://192.168.1.20:8080/v1'],
      ['deepseek', 'https://my-relay.example.com:8443/api/v1/'],
    ] as const;
    for (const [vendor, url] of urls) {
      const r = checkVendorEndpoint(vendor, url);
      expect(r.ok, `${vendor} ${url}`).toBe(true);
      if (r.ok) {
        expect(r.vendor.baseUrl.endsWith('/')).toBe(false);
      }
    }
  });

  it('拒绝非法协议、空串（custom）、userinfo、query 与 hash', () => {
    expect(checkVendorEndpoint('custom', '').ok).toBe(false);
    expect(checkVendorEndpoint('custom', '   ').ok).toBe(false);
    // 预设供应商留空则回落默认端点
    expect(checkVendorEndpoint('deepseek', '').ok).toBe(true);

    const bad = [
      'api.deepseek.com',
      'file:///etc/passwd',
      'javascript:fetch("https://evil.com")',
      'https://user:pass@evil.com/v1',
      'https://api.deepseek.com/?next=https://evil.com',
      'https://api.deepseek.com/#@evil.com',
    ];
    for (const url of bad) {
      expect(checkVendorEndpoint('deepseek', url).ok, url).toBe(false);
      expect(checkVendorEndpoint('custom', url).ok, url).toBe(false);
    }
  });

  it('拒绝未知 vendor', () => {
    for (const v of ['ollama', '', '__proto__', 'constructor', 'toString']) {
      expect(checkVendorEndpoint(v, DS).ok).toBe(false);
    }
  });
});

describe('多模型关联与任意渠道接入（无合规/海外套餐封锁）', () => {
  it('一个 URL + 一个 Key 可关联多个模型并持久化', async () => {
    const r = await add({
      label: 'Magpie 本地网关',
      vendor: 'magpie',
      baseUrl: 'http://127.0.0.1:3425/v1/',
      model: 'gpt-4o',
      models: ['gpt-4o', 'dall-e-3', 'sora-2', 'gpt-4o'],
    });
    expect(r).toEqual({ ok: true });
    const p = await prisma.modelProvider.findFirst({ where: { tenantId: session.tenantId } });
    expect(p?.vendor).toBe('magpie');
    expect(p?.baseUrl).toBe('http://127.0.0.1:3425/v1');
    expect(p?.model).toBe('gpt-4o');
    expect(parseProviderModels(p?.models)).toEqual([
      { id: 'gpt-4o', kind: 'chat' },
      { id: 'dall-e-3', kind: 'image' },
      { id: 'sora-2', kind: 'video' },
    ]);
  });

  it('actUpdateProvider 可修改 baseUrl、默认模型和关联模型列表', async () => {
    await add({ label: 'Relay', vendor: 'custom', baseUrl: 'https://relay.example.com/v1', model: 'm1', models: ['m1'] });
    const p = await prisma.modelProvider.findFirstOrThrow({ where: { tenantId: session.tenantId } });

    const up = await actUpdateProvider({
      id: p.id,
      baseUrl: 'http://127.0.0.1:3425/v1',
      model: 'claude-sonnet-4-5',
      models: toEntries(['claude-sonnet-4-5', 'flux-pro', 'veo-3']),
    });
    expect(up).toEqual({ ok: true });

    const updated = await prisma.modelProvider.findUniqueOrThrow({ where: { id: p.id } });
    expect(updated.baseUrl).toBe('http://127.0.0.1:3425/v1');
    expect(updated.model).toBe('claude-sonnet-4-5');
    expect(parseProviderModels(updated.models).map((m) => m.id)).toEqual([
      'claude-sonnet-4-5',
      'flux-pro',
      'veo-3',
    ]);
  });

  it('free/personal/team 套餐均可配置 openai/claude/gemini/magpie 等渠道（不卡企业版）', async () => {
    for (const plan of ['free', 'personal', 'team', 'enterprise']) {
      session.plan = plan;
      const r = await add({
        label: `OpenAI-${plan}`,
        vendor: 'openai',
        baseUrl: LLM_VENDORS.openai.baseUrl,
        model: 'gpt-4o',
      });
      expect(r.ok, plan).toBe(true);
    }
    expect(['free', 'personal', 'team', 'enterprise'].every(canUseOverseas)).toBe(true);
  });

  it('actSetRouting 支持为生图、视频等所有功能路由任意渠道与 providerId::modelId', async () => {
    await add({
      label: 'Magpie',
      vendor: 'magpie',
      baseUrl: 'http://127.0.0.1:3425/v1',
      model: 'gpt-4o',
      models: ['gpt-4o', 'dall-e-3', 'sora-2'],
    });
    const p = await prisma.modelProvider.findFirstOrThrow({ where: { tenantId: session.tenantId } });

    expect(await actSetRouting('image', encodeModelChoice(p.id, 'dall-e-3'))).toEqual({ ok: true });
    expect(await actSetRouting('video', encodeModelChoice(p.id, 'sora-2'))).toEqual({ ok: true });
    expect(await actSetRouting('chat', p.id)).toEqual({ ok: true });

    const updated = await prisma.modelProvider.findUniqueOrThrow({ where: { id: p.id } });
    const routing = JSON.parse(updated.routing ?? '{}') as Record<string, string>;
    expect(routing.image).toBe(`${p.id}::dall-e-3`);
    expect(routing.video).toBe(`${p.id}::sora-2`);
    expect(routing.chat).toBe(p.id);
  });
});
