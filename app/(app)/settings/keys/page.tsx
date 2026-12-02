import Link from 'next/link';
import { prisma } from '@/lib/db';
import { getSession } from '@/lib/session';
import { parseJson } from '@/lib/json';
import { decryptKey, maskKey } from '@/lib/crypto';
import { can } from '@/lib/rbac';
import { LLM_FUNCTIONS, type LlmFunction, looksNonChatModel } from '@/lib/constants';
import { listIngestTokens } from '@/lib/ingest/token';
import { Card, Stat, Empty } from '@/components/ui';
import { Icon } from '@/components/icons';
import { ProviderForm } from '../ProviderForm';
import { ProviderRow } from '../ProviderRow';
import { FunctionRouting } from '../FunctionRouting';
import { IngestTokenCard } from '../IngestTokenCard';
import { PublishChannelCard, type CredView } from '../PublishChannelCard';
import { CheckAllCard } from './CheckAllCard';
import { HubHeader } from '@/components/HubHeader';
import { getServerLang } from '@/lib/i18n/server';
import { can as editionCan } from '@/lib/edition';
import { getChatgptChannel, chatgptChannelView, CHATGPT_VENDOR } from '@/lib/llm/chatgpt/channel';
import { codexCliAvailable } from '@/lib/llm/chatgpt/auth';
import { ChatgptSubscriptionCard } from '../ChatgptSubscriptionCard';
import { parseModelChoice, parseProviderModels } from '@/lib/llm/provider-models';

export const dynamic = 'force-dynamic';

const VENDOR_LABEL: Record<string, { zh: string; en: string }> = {
  magpie: { zh: 'Magpie', en: 'Magpie' },
  deepseek: { zh: 'DeepSeek', en: 'DeepSeek' },
  qwen: { zh: '通义千问', en: 'Tongyi Qwen' },
  kimi: { zh: 'Kimi', en: 'Kimi' },
  glm: { zh: '智谱 GLM', en: 'Zhipu GLM' },
  hunyuan: { zh: '腾讯混元', en: 'Tencent Hunyuan' },
  doubao: { zh: '字节豆包', en: 'ByteDance Doubao' },
  baichuan: { zh: '百川智能', en: 'Baichuan' },
  minimax: { zh: 'MiniMax', en: 'MiniMax' },
  yi: { zh: '零一万物', en: '01.AI' },
  spark: { zh: '讯飞星火', en: 'iFlytek Spark' },
  stepfun: { zh: '阶跃星辰', en: 'StepFun' },
  sensenova: { zh: '商汤日日新', en: 'SenseNova' },
  openai: { zh: 'OpenAI', en: 'OpenAI' },
  claude: { zh: 'Claude', en: 'Claude' },
  gemini: { zh: 'Gemini', en: 'Gemini' },
  groq: { zh: 'Groq', en: 'Groq' },
  mistral: { zh: 'Mistral AI', en: 'Mistral AI' },
  perplexity: { zh: 'Perplexity', en: 'Perplexity' },
  together: { zh: 'Together AI', en: 'Together AI' },
  deepinfra: { zh: 'DeepInfra', en: 'DeepInfra' },
  custom: { zh: '自定义', en: 'Custom' },
  chatgpt: { zh: 'ChatGPT 订阅', en: 'ChatGPT subscription' },
};

const STATUS_META: Record<string, { dot: string; textZh: string; textEn: string }> = {
  ok: { dot: 'dot-green', textZh: '连通正常', textEn: 'Connected' },
  failed: { dot: 'dot-red', textZh: '连通失败', textEn: 'Failed' },
  untested: { dot: 'dot-amber', textZh: '未测试', textEn: 'Untested' },
};

const FN_META: Record<LlmFunction, { name: string; nameEn: string; tier: string; tierEn: string; desc: string; descEn: string; overridable: boolean }> = {
  scoring: { name: '选题打分', nameEn: 'Topic Scoring', tier: '便宜小模型', tierEn: 'Cost-Effective Small Model', desc: '高频调用，用便宜模型控成本；要求支持 JSON 输出', descEn: 'High-frequency calls, cost-effective; requires JSON output support', overridable: true },
  generation: { name: '内容生成', nameEn: 'Content Generation', tier: '强模型', tierEn: 'Flagship Model', desc: '各平台变体生成，质量优先，用旗舰模型', descEn: 'Platform-specific variations, quality prioritized', overridable: true },
  advisor: { name: '智囊团会诊', nameEn: 'Advisor Council', tier: '强模型', tierEn: 'Flagship Model', desc: '12 人物多视角推理，低频高价值', descEn: '12-persona multi-angle reasoning, high value', overridable: true },
  compliance: { name: '合规复检', nameEn: 'Compliance Re-check', tier: '跟随生成', tierEn: 'Follows Generation', desc: '并入生成调用；出口过滤始终由平台侧执行', descEn: 'Merged into generation; outbound filtering enforced by platform', overridable: false },
  chat: { name: 'AI 助手对话', nameEn: 'AI Assistant Chat', tier: '中档模型', tierEn: 'Mid-Tier Model', desc: '交互式问答；执行模式不单独配的话也走这条', descEn: 'Interactive Q&A; execution mode defaults to this if unassigned', overridable: true },
  diagnosis: { name: '算法教练诊断/优化', nameEn: 'Algorithm Coach Diagnosis', tier: '中档模型', tierEn: 'Mid-Tier Model', desc: '创作工坊实时诊断的 LLM 优化与教练点评', descEn: 'Real-time studio diagnostics & coach reviews', overridable: true },
  video: { name: '视频理解', nameEn: 'Video Understanding', tier: '方舟 / Gemini / 自定义', tierEn: 'Ark / Gemini / Custom', desc: '默认走你自己的豆包渠道（一次视频抵几十次文本，平台不垫付）；也可指到 Gemini 或 custom 渠道（如经代理跑 Gemini 3.x）', descEn: 'Defaults to your Doubao channel (one video call = dozens of text calls, platform does not advance costs); or route to Gemini / custom channel (e.g. Gemini 3.x via proxy)', overridable: true },
  image: { name: '封面生图', nameEn: 'Cover Image Gen', tier: '即梦 / 自定义端点', tierEn: 'Jimeng / Custom Endpoint', desc: '默认走即梦（自动复用你的任一豆包渠道 Key）；也可指到一条 custom 渠道，走你的 OpenAI 兼容生图代理（如 Nano Banana 2）', descEn: 'Defaults to Jimeng (auto-reuses any Doubao channel key); or route to a custom channel via your OpenAI-compatible image proxy (e.g. Nano Banana 2)', overridable: true },
  agent: { name: '执行模式（任务台派活）', nameEn: 'Agent Mode (Task Dispatch)', tier: '会用工具的模型', tierEn: 'Tool-Use Model', desc: '不配就跟随「AI 助手对话」。派活时它要连续调用工具，模型对 function calling 的支持越稳越好', descEn: 'Defaults to AI Assistant Chat. Requires solid function calling support for sequential tool use', overridable: true },
};

export default async function KeysPage() {
  const [s, lang] = await Promise.all([getSession(), getServerLang()]);
  const isEn = lang === 'en';
  const canManage = can(s.role, 'byok.manage');

  const [providers, workspace, ingestTokens, pubCreds, botIntegrations] = await Promise.all([
    prisma.modelProvider.findMany({ where: { tenantId: s.tenantId }, orderBy: { createdAt: 'asc' } }),
    prisma.workspace.findUnique({ where: { id: s.workspaceId }, select: { ingestToken: true } }),
    listIngestTokens(s.workspaceId),
    // 走官方接口的平台都在这一张表里（公众号 / 微博），一次取回来按平台分
    prisma.publishCredential.findMany({
      where: { accountId: s.accountId },
      select: {
        platform: true,
        appId: true,
        status: true,
        lastError: true,
        linkUrl: true,
        externalUid: true,
        tokenExpiresAt: true,
      },
    }),
    prisma.botIntegration.findMany({
      where: { workspaceId: s.workspaceId },
      select: { id: true, enabled: true },
    }),
  ]);
  const credOf = (platform: string): CredView => {
    const c = pubCreds.find((x) => x.platform === platform);
    return c ? { ...c, tokenExpiresAt: c.tokenExpiresAt ? c.tokenExpiresAt.toISOString() : null } : null;
  };
  const wxCred = credOf('wechat');
  const wbCred = credOf('weibo');

  // ChatGPT 订阅渠道（2026-09-15）：只在整机版/私有化渲染；SaaS 连卡都不出（server action 那边也拒）
  const chatgptOn = editionCan('chatgptSubscription');
  const chatgptRow = chatgptOn ? await getChatgptChannel(s.tenantId) : null;
  const chatgptView = chatgptRow ? chatgptChannelView(chatgptRow) : null;

  const totalBotCount = botIntegrations.length;
  const activeBotCount = botIntegrations.filter((b) => b.enabled).length;

  // 「连通正常」只数真的通过对话测试的：只有非对话模型且没测过对话的排除
  const okCount = providers.filter((p) => {
    if (p.status !== 'ok') return false;
    const all = parseProviderModels(p.models, p.model);
    return all.some((m) => !looksNonChatModel(m.id));
  }).length;
  const imageReadyCount = providers.filter((p) => {
    if (p.status === 'failed') return false;
    if (p.vendor === 'doubao') return true;
    const routing = parseJson<Record<string, string>>(p.routing, {});
    if (parseModelChoice(routing.image).providerId === p.id) return true;
    return parseProviderModels(p.models, p.model).some((m) => m.kind === 'image');
  }).length;

  const routedProviderId = (fn: LlmFunction): string => {
    for (const p of providers) {
      const routing = parseJson<Record<string, string>>(p.routing, {});
      const val = routing[fn];
      if (!val) continue;
      if (parseModelChoice(val).providerId === p.id) return val;
    }
    return '';
  };
  const routableProviders = providers.map((p) => ({
    id: p.id,
    label: p.label,
    vendor: p.vendor,
    status: p.status,
    model: p.model,
    models: parseProviderModels(p.models, p.model),
  }));

  return (
    <>
      <HubHeader
        title={isEn ? 'Integrations & API Keys' : '接入与密钥'}
        hint={isEn ? 'Model keys, image generation, publishing channels, ingest tokens, bots — all credentials in one place' : '模型 Key、生图、发布通道、采集令牌、机器人——所有要填 Key 的地方都在这一页'}
        action={<Link href="/settings" className="btn btn-sm btn-ghost"><Icon.settings size={13} /> {isEn ? 'Runtime Settings' : '运行设置'}</Link>}
      />

      <div className="grid-stats">
        <Stat label={isEn ? 'Model Channels' : '模型渠道'} value={providers.length} foot={isEn ? `${okCount} operational` : `${okCount} 条连通正常`} />
        <Stat
          label={isEn ? 'Image Gen' : '生图能力'}
          value={imageReadyCount > 0 ? (isEn ? 'Ready' : '已就绪') : (isEn ? 'Unconfigured' : '未配')}
          foot={imageReadyCount > 0 ? (isEn ? `${imageReadyCount} channel(s) ready` : `${imageReadyCount} 条渠道可用`) : (isEn ? 'Configure or select an image model' : '可添加 Magpie / 豆包 / 生图模型')}
        />
        <Stat
          label={isEn ? 'Publishing Channels' : '发布通道'}
          value={[wxCred && (isEn ? 'WeChat OA' : '公众号'), wbCred && (isEn ? 'Weibo' : '微博')].filter(Boolean).join(' · ') || (isEn ? 'Unconfigured' : '未配')}
          foot={isEn ? 'WeChat OA drafts · Weibo direct posting' : '公众号写草稿箱 · 微博直接发出'}
        />
        <Stat
          label={isEn ? 'Bots' : '机器人'}
          value={activeBotCount}
          foot={isEn ? `${totalBotCount} in Channels` : `共 ${totalBotCount} 个 · 去「消息渠道」配置`}
          href="/notifications"
        />
      </div>

      <CheckAllCard readOnly={!canManage} />

      {chatgptOn && <ChatgptSubscriptionCard view={chatgptView} cliAvailable={codexCliAvailable()} readOnly={!canManage} />}

      <Card
        title={isEn ? 'Model Channels (BYOK)' : '模型渠道（BYOK）'}
        sub={isEn ? 'Encrypted storage · Write-only · Bring your own AI keys, platform only charges tooling fee' : '加密存储 · 只写不读 · 用你自己的 AI 账号，平台只收工具钱'}
        style={{ marginBottom: 16 }}
        action={<span className="badge badge-brand"><Icon.cpu size={13} /> {isEn ? 'OpenAI Compatible' : 'OpenAI 兼容协议'}</span>}
      >
        {providers.length === 0 ? (
          <Empty icon="🔌" text={isEn ? 'No model channels configured yet. Use the form below to add your first API key.' : '还没有配置模型渠道，用下方表单添加你的第一把 Key'} />
        ) : (
          <div className="stack" style={{ gap: 12, marginBottom: 18 }}>
            {providers.map((p) => {
              const entries = parseProviderModels(p.models, p.model);
              const hasChatModel = entries.some((m) => !looksNonChatModel(m.id));
              const nonChat = !hasChatModel && looksNonChatModel(p.model);
              const st = p.status === 'ok' && nonChat
                ? { dot: 'dot-amber', text: isEn ? 'Verified upon gen' : '出图时验证' }
                : {
                    dot: (STATUS_META[p.status] ?? STATUS_META.untested).dot,
                    text: isEn ? (STATUS_META[p.status] ?? STATUS_META.untested).textEn : (STATUS_META[p.status] ?? STATUS_META.untested).textZh,
                  };
              // ChatGPT 订阅那一行里存的是 OAuth token 不是 Key，脱敏显示一个 JSON 片段没有意义
              const masked = p.vendor === CHATGPT_VENDOR ? (isEn ? 'subscription login · no key' : '订阅登录 · 无 Key') : maskKey(decryptKey(p.apiKeyEnc));
              const vendorInfo = VENDOR_LABEL[p.vendor];
              const vendorName = vendorInfo ? (isEn ? vendorInfo.en : vendorInfo.zh) : p.vendor;
              return (
                <div key={p.id} className="card" style={{ padding: 14, boxShadow: 'none', background: 'var(--surface-2)' }}>
                  <div className="row-between wrap" style={{ gap: 10 }}>
                    <div className="row wrap" style={{ gap: 10, alignItems: 'center' }}>
                      <b>{p.label}</b>
                      <span className="badge badge-gray">{vendorName}</span>
                      {p.isDefault && <span className="badge badge-brand">{isEn ? 'Default' : '默认'}</span>}
                      <span className="row" style={{ gap: 5, alignItems: 'center' }}>
                        <span className={`dot ${st.dot}`} />
                        <span className="small muted">{st.text}</span>
                      </span>
                    </div>
                  </div>
                  <div className="wrap small muted mono" style={{ gap: 14, margin: '8px 0 6px' }}>
                    <span>{isEn ? 'Default Model' : '默认模型'} {p.model}</span>
                    <span>Key {masked}</span>
                    <span>{p.baseUrl}</span>
                  </div>
                  {entries.length > 0 && (
                    <div className="row wrap" style={{ gap: 6, marginBottom: 10 }}>
                      {entries.map((m) => (
                        <span
                          key={m.id}
                          className={`badge ${m.id === p.model ? 'badge-brand' : 'badge-gray'}`}
                          style={{ fontSize: 11 }}
                        >
                          <span className="mono">{m.label ? `${m.label} (${m.id})` : m.id}</span>
                          {m.kind && m.kind !== 'chat' ? ` · ${m.kind}` : ''}
                        </span>
                      ))}
                    </div>
                  )}
                  <ProviderRow
                    id={p.id}
                    label={p.label}
                    vendor={p.vendor}
                    baseUrl={p.baseUrl}
                    model={p.model}
                    models={entries}
                    isDefault={p.isDefault}
                  />
                </div>
              );
            })}
          </div>
        )}

        <div className="divider" />
        <div className="card-title" style={{ margin: '4px 0 12px' }}>
          {isEn ? 'Add Channel' : '添加渠道'} <span className="card-sub">{isEn ? 'One endpoint + one Key can bind multiple models (supports Magpie / OpenAI-compatible)' : '一个链接 + 一把 Key 关联多个模型（支持 Magpie 与任意 OpenAI 兼容接口）'}</span>
        </div>
        <ProviderForm />

        <div className="divider" style={{ margin: '18px 0 12px' }} />
        <div className="card-title" style={{ marginBottom: 6 }}>
          {isEn ? 'Function Routing' : '按功能路由'} <span className="card-sub">{isEn ? 'Assign any channel or specific model to each capability' : '可按功能精确指定某个渠道下的某个模型；未指定的走默认渠道'}</span>
        </div>
        <div className="stack" style={{ gap: 8 }}>
          {LLM_FUNCTIONS.map((fn) => {
            const m = FN_META[fn];
            return (
              <div key={fn} className="row-between wrap" style={{ gap: 8, padding: '8px 0', borderTop: '1px solid var(--surface-2)' }}>
                <div style={{ flex: 1, minWidth: 180 }}>
                  <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                    <b className="small">{isEn ? m.nameEn : m.name}</b>
                    <span className="badge badge-gray">{isEn ? m.tierEn : m.tier}</span>
                    {!m.overridable && <span className="badge badge-amber">{isEn ? 'Non-overridable' : '不可覆盖'}</span>}
                  </div>
                  <div className="small muted" style={{ marginTop: 3 }}>{isEn ? m.descEn : m.desc}</div>
                </div>
                {m.overridable ? (
                  <FunctionRouting
                    fn={fn}
                    current={routedProviderId(fn)}
                    providers={routableProviders}
                  />
                ) : (
                  <span className="small mono">{isEn ? 'Follows generation' : '跟随生成'}</span>
                )}
              </div>
            );
          })}
        </div>
      </Card>

      <PublishChannelCard wechat={wxCred} weibo={wbCred} readOnly={!canManage} />

      <Card
        title={isEn ? 'Extension Ingest Tokens' : '插件采集令牌'}
        sub={isEn ? 'Used by browser extension to push data · Grants write-only access to this workspace' : '浏览器插件用它回传数据 · 一枚令牌只授权「写入本工作区」这一件事'}
        style={{ marginBottom: 16 }}
      >
        <p className="small muted" style={{ marginBottom: 10, lineHeight: 1.7 }}>
          {isEn ? (
            <>
              <Link href="/extension" style={{ color: 'var(--brand)', fontWeight: 600 }}>Download & install "Beacon Ingest Assistant" →</Link>
              {' '}(Chrome / Edge / 360 / Brave), and enter the token below in extension settings.
              It is also used for one-click publishing and diagnostic reporting.
            </>
          ) : (
            <>
              <Link href="/extension" style={{ color: 'var(--brand)', fontWeight: 600 }}>下载并安装「烽火台采集助手」→</Link>
              （Chrome / Edge / 360 / Brave），把下方令牌填进插件设置。
              它也是「一键发布」把内容交给插件、以及插件上报解析失效样本用的同一枚令牌。
            </>
          )}
        </p>
        <IngestTokenCard active={ingestTokens.active} revoked={ingestTokens.revoked} legacyToken={workspace?.ingestToken ?? null} />
      </Card>

      <Card
        title={isEn ? 'Bot & Notification Channels' : '消息机器人与渠道'}
        sub={isEn ? 'Feishu / DingTalk / WeCom / WeChat push notifications and ChatOps' : '飞书 / 钉钉 / 企微 / 微信出站推送与群聊交互'}
        style={{ marginBottom: 16 }}
        action={
          <Link href="/notifications" className="btn btn-sm btn-primary">
            <Icon.chat size={13} /> {isEn ? 'Manage in Notification Channels →' : '前往「消息渠道」管理 →'}
          </Link>
        }
      >
        <p className="small muted" style={{ margin: 0, lineHeight: 1.8 }}>
          {isEn ? (
            <>
              Bot credentials, group Webhook URLs, push schedules, and inbound ChatOps commands are centrally managed in{' '}
              <Link href="/notifications" style={{ color: 'var(--brand)', fontWeight: 600 }}>Notification Channels →</Link>.
              Credentials and event triggers are configured together there to avoid duplicate settings.
            </>
          ) : (
            <>
              机器人的群 Webhook、自建应用凭据、推送事件与群指令已全部归拢至{' '}
              <Link href="/notifications" style={{ color: 'var(--brand)', fontWeight: 600 }}>消息渠道 →</Link>
              统一管理与配置，此处不再重复设置，避免多处维护造成状态混淆。
            </>
          )}
        </p>
      </Card>
    </>
  );
}
