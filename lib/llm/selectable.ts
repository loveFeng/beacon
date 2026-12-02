import { prisma } from '@/lib/db';
import { can } from '@/lib/edition';
import { LLM_VENDORS } from '@/lib/constants';
import { PLATFORM_PROVIDER_ID } from './gateway';
import {
  encodeModelChoice,
  inferModelKind,
  parseModelChoice,
  parseProviderModels,
  type ModelKind,
  type SelectableModel,
} from './provider-models';

export type { ModelKind, SelectableModel } from './provider-models';

export const AUTO_MODEL_ID = 'auto';

/**
 * 把界面上选的模型 id 归一成可落库的 providerId（2026-09-11 按任务选模型，支持 providerId::modelId）。
 *   ''/auto/undefined → null（按功能路由，旧行为）
 *   'platform'        → 'platform'（这个形态开了平台渠道才认）
 *   其它              → 必须是本租户一条没失效的 ModelProvider，否则报错——别人的 id 静默落回自动会让用户以为选中了
 */
export async function normalizeProviderChoice(tenantId: string, id: string | null | undefined): Promise<{ ok: true; providerId: string | null } | { ok: false; error: string }> {
  const v = (id ?? '').trim();
  if (!v || v === AUTO_MODEL_ID) return { ok: true, providerId: null };
  if (v === PLATFORM_PROVIDER_ID) return can('platformLlmChannel') ? { ok: true, providerId: PLATFORM_PROVIDER_ID } : { ok: false, error: '这个部署形态没有平台模型渠道' };
  const { providerId, modelId } = parseModelChoice(v);
  const p = await prisma.modelProvider.findFirst({ where: { id: providerId, tenantId, status: { not: 'failed' } }, select: { id: true } });
  return p ? { ok: true, providerId: encodeModelChoice(p.id, modelId) } : { ok: false, error: '选的模型渠道不存在或已失效，去「接入与密钥」看一眼' };
}

/** providerId（含 providerId::modelId） → 给人看的名字。null = 自动。 */
export async function providerLabel(tenantId: string, id: string | null | undefined, lang: string = 'zh'): Promise<string> {
  const isEn = lang === 'en';
  if (!id || id === AUTO_MODEL_ID) return isEn ? 'Auto' : '自动';
  if (id === PLATFORM_PROVIDER_ID) return isEn ? 'Platform default' : '平台默认模型';
  const { providerId, modelId } = parseModelChoice(id);
  const p = await prisma.modelProvider.findFirst({ where: { id: providerId, tenantId }, select: { label: true, vendor: true, model: true, status: true } });
  if (!p) return isEn ? 'Channel removed' : '（渠道已删除，按自动跑）';
  const vendor = p.vendor === 'chatgpt' ? (isEn ? 'ChatGPT subscription' : 'ChatGPT 订阅') : LLM_VENDORS[p.vendor]?.name ?? p.vendor;
  const shownModel = modelId || p.model;
  return `${p.label || vendor}${shownModel ? ` · ${shownModel}` : ''}${p.status === 'failed' ? (isEn ? ' (failed)' : '（已失效）') : ''}`;
}

/** 这次派活可以选哪些模型（一条渠道下关联的多个模型会逐条展开，值为 providerId::modelId）。 */
export async function listSelectableModels(
  tenantId: string,
  lang: string = 'zh',
  opts?: { kind?: ModelKind | 'all' },
): Promise<SelectableModel[]> {
  const isEn = lang === 'en';
  const out: SelectableModel[] = [
    {
      id: AUTO_MODEL_ID,
      label: isEn ? 'Auto' : '自动',
      model: null,
      kind: 'auto',
      overseas: false,
      note: isEn
        ? 'Routes automatically by function; uses default provider if unconfigured'
        : '按你在「接入与密钥」里配的功能路由挑，没配就用默认渠道',
    },
  ];

  // status: 'failed' 的不列——列出来点了必报错，等于给用户一个坏选项。
  // 'untested' 保留：没测过不代表不能用，而且不列会让刚填完 Key 的用户以为没生效。
  const providers = await prisma.modelProvider.findMany({
    where: { tenantId, status: { not: 'failed' } },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
  });
  const vendorName = (v: string) => (v === 'chatgpt' ? (isEn ? 'ChatGPT subscription' : 'ChatGPT 订阅') : LLM_VENDORS[v]?.name ?? v);

  for (const p of providers) {
    const channelName = p.label || vendorName(p.vendor);
    const entries = parseProviderModels(p.models, p.model);
    const list = entries.length > 0 ? entries : [{ id: p.model || '', kind: inferModelKind(p.model || '') }];

    for (const entry of list) {
      const modelId = entry.id.trim();
      const entryKind = entry.kind ?? inferModelKind(modelId, entry.supportedEndpoints);
      const id = modelId ? encodeModelChoice(p.id, modelId) : p.id;
      const isPrimary = modelId === p.model;
      const modelDisplay = entry.label ? `${entry.label} (${modelId})` : modelId;

      out.push({
        id,
        label: channelName,
        model: modelDisplay || null,
        kind: 'byok',
        overseas: p.region === 'overseas',
        providerId: p.id,
        vendor: vendorName(p.vendor),
        modelKind: entryKind,
        note: isEn
          ? `${p.isDefault && isPrimary ? 'Default · ' : ''}${channelName} · uses your quota`
          : `${p.isDefault && isPrimary ? '默认 · ' : ''}${channelName} · 烧你自己的额度`,
      });
    }
  }

  // 若调用方按能力提示了 kind（例如图片/视频工坊），把匹配能力的模型排到自接入前面，仍保留所有自接入模型供自由选择
  if (opts?.kind && opts.kind !== 'all') {
    const want = opts.kind;
    const head = out.slice(0, 1);
    const byok = out.slice(1).sort((a, b) => {
      const am = a.modelKind === want ? 0 : 1;
      const bm = b.modelKind === want ? 0 : 1;
      return am - bm;
    });
    out.splice(0, out.length, ...head, ...byok);
  }

  // 企业版没有平台垫付渠道（lib/llm/gateway.ts 对 platform 段整段跳过），
  // 列出来就是告诉客户一个他机器上不存在的东西可以用。
  if (can('platformLlmChannel')) {
    out.push({
      id: PLATFORM_PROVIDER_ID,
      label: isEn ? 'Platform Default Model' : '平台默认模型',
      model: null,
      kind: 'platform',
      overseas: false,
      note: isEn
        ? 'Platform covered · billed by plan tier, no key needed'
        : '平台垫付 · 按套餐分档计费，不用自己填 Key',
    });
  }
  return out;
}
