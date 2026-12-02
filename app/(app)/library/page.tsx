import { prisma } from '@/lib/db';
import { getSession } from '@/lib/session';
import { parseJson } from '@/lib/json';
import { getServerLang } from '@/lib/i18n/server';
import { listSelectableModels } from '@/lib/llm/selectable';
import { LibraryConsole, type LibraryItem } from './LibraryConsole';

export const dynamic = 'force-dynamic';

export default async function LibraryPage() {
  const s = await getSession();
  const lang = await getServerLang();

  const [rows, channels, models] = await Promise.all([
    prisma.inspirationItem.findMany({
      where: {
        workspaceId: s.workspaceId,
        source: 'clip',
        OR: [{ accountId: null }, { accountId: s.accountId }],
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    }),
    prisma.modelProvider.count({
      where: { tenantId: s.tenantId, status: { not: 'failed' } },
    }),
    listSelectableModels(s.tenantId, lang, { kind: 'video' }),
  ]);

  const items: LibraryItem[] = rows.map((r) => ({
    id: r.id,
    title: r.title,
    url: r.url,
    author: r.author,
    platform: r.platform,
    note: r.note,
    summary: r.summary,
    points: parseJson<string[]>(r.points, []),
    analysis: r.analysis,
    excerpt: (r.content ?? '').slice(0, 300),
    chars: r.content?.length ?? 0,
    state: r.state,
    createdAt: r.createdAt.toISOString(),
  }));

  return <LibraryConsole items={items} hasArkChannel={channels > 0 || models.some((m) => m.id !== 'auto')} models={models} />;
}
