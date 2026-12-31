import { randomUUID } from 'node:crypto';
import type { PersonaCard, RegionPack } from '@almost-real/shared';
import type { SqliteDb } from '../db/client';
import { config as envConfig } from '../config';

export interface SearchResult {
  title?: string;
  snippet: string;
  url?: string;
}
export interface SearchOutcome {
  query: string;
  provider: string;
  results: SearchResult[];
  block: string;
  at: number;
}

const WEATHER_RE = /(天气|气温|温度|降温|升温|下雨|下雪|冷不冷|热不热|穿什么|风大|几点天黑|雪况)/u;
const INFO_RE =
  /(怎么样|多少钱|价格|门票|开了吗|开门|关门|营业|时间|推荐|好吃吗|好玩吗|最近|比赛|演出|展览|电影|怎么去|人多|值得|新开|排队|预报|明天|后天|今天)/u;

/** 兴趣/生活半径过滤器：只查她关心的事；不查任务/百科/工作/隐私 */
export function shouldSearch(text: string, card: PersonaCard, region: RegionPack): boolean {
  const t = text.trim();
  if (t.length < 2) return false;
  if (/(帮我写|总结|工作汇报|纳斯达克|股票|基金|比特币|写代码|翻译|查一下资料)/u.test(t)) return false;
  if (/(我妈|我爸|住院|病历|银行卡|身份证|工资|住在哪|地址)/u.test(t)) return false;
  const deep = card.interests.deep.join(' ') + ' ' + card.opinions.map((o) => o.topic).join(' ');
  const regionNames = region.places.flatMap((p) => [p.name, ...p.aliases]).join(' ');
  const cares =
    deep.split(/\s+/).some((w) => w && t.includes(w)) ||
    /(南山|滑雪|拌面|内容|卡瓦斯)/u.test(t) ||
    (regionNames && new RegExp(`(${region.places.map((p) => p.name).join('|')})`, 'u').test(t));
  if (WEATHER_RE.test(t)) return true; // 本地天气是生活半径的一部分
  if (cares && INFO_RE.test(t)) return true;
  if (cares && /(天气|门票|营业|店|好吃|好玩|演出|比赛)/u.test(t)) return true;
  return false;
}

function weatherMock(city: string, now: number): string {
  const d = new Date(now);
  const day = d.getDate();
  const cold = d.getMonth() <= 1 || d.getMonth() >= 10;
  if (cold)
    return `${city}明天降温，多云转晴，气温 -9℃ 到 0℃，西北风 3 级；早晚更冷，出门要穿厚外套，路上可能结冰。`;
  return `${city}明天多云，气温 ${18 + (day % 5)}℃ 到 ${26 + (day % 3)}℃，早晚温差大，带件薄外套。`;
}

function mockSearch(query: string, card: PersonaCard, region: RegionPack, now: number): SearchResult[] {
  const city = card.city || region.city || '本地';
  if (WEATHER_RE.test(query)) return [{ snippet: weatherMock(city, now) }];
  if (/(南山|滑雪|雪场)/u.test(query)) {
    return [{ snippet: '南山滑雪场本周正常开放，初级道和中级道都开着，周末人多，下午风大，最好上午去。' }];
  }
  if (/(店|拌面|餐厅|好吃|营业|排队|咖啡)/u.test(query)) {
    return [{ snippet: '那家店最近还在营业，晚上八点后要排队；拌面可以加面，老板说最近换了个新厨师。' }];
  }
  if (/(电影|演出|展览|比赛)/u.test(query)) {
    return [{ snippet: '这周本地有一场小展和一场周末演出，票不算贵，下午场人少。' }];
  }
  if (/(内容|创作|剪辑|编辑)/u.test(query)) {
    return [
      { snippet: '最近本地做内容的人在用更短的竖屏，前三秒先给结论；剪映新版本有个自动字幕的小更新。' },
    ];
  }
  return [{ snippet: `本地生活信息：${city}最近有人聊到这件事，说法不完全一致，先别当成定论。` }];
}

function cacheGet(sqlite: SqliteDb, query: string, provider: string, now: number): SearchResult[] | null {
  const row = sqlite
    .prepare(
      'SELECT results_json FROM search_cache WHERE query = ? AND provider = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 1',
    )
    .get(query, provider, now) as { results_json: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.results_json) as SearchResult[];
  } catch {
    return null;
  }
}

function cacheSet(
  sqlite: SqliteDb,
  query: string,
  provider: string,
  results: SearchResult[],
  now: number,
  ttlMs: number,
): void {
  sqlite
    .prepare(
      'INSERT INTO search_cache (id, query, provider, results_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(`sc-${randomUUID()}`, query, provider, JSON.stringify(results), now, now + ttlMs);
}

async function searxng(query: string, timeoutMs: number): Promise<SearchResult[]> {
  const base = envConfig.search.baseUrl.replace(/\/$/, '');
  if (!base) throw new Error('search_base_url_missing');
  const url = `${base}/search?q=${encodeURIComponent(query)}&format=json&language=zh-CN`;
  const res = await fetch(url, {
    method: 'GET',
    headers: envConfig.search.apiKey ? { authorization: `Bearer ${envConfig.search.apiKey}` } : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`search_http_${res.status}`);
  const data = (await res.json()) as { results?: { title?: string; content?: string; url?: string }[] };
  return (data.results ?? [])
    .slice(0, 5)
    .map((r) => ({ title: r.title, snippet: String(r.content ?? '').slice(0, 220), url: r.url }))
    .filter((r) => r.snippet);
}

/**
 * 附录 A 决策 12：联网搜索保留但后台化。
 * - 只查她关心的事（兴趣/本地/天气），不查任务、百科、隐私；
 * - 她不会说“我查一下”、不报来源、不贴结果；
 * - provider=mock 是本地可复现替身；searxng 需要 SEARCH_BASE_URL（外部依赖，未真实验证）。
 */
export async function searchBackstage(
  sqlite: SqliteDb,
  text: string,
  card: PersonaCard,
  region: RegionPack,
  now: number,
): Promise<SearchOutcome | null> {
  const provider = envConfig.search.provider || 'mock';
  if (provider === 'off' || provider === 'none') return null;
  if (!shouldSearch(text, card, region)) return null;
  const q = text.replace(/\s+/g, ' ').trim().slice(0, 160);
  const cacheKey = `${provider}|${q}`;
  const cached = cacheGet(sqlite, cacheKey, provider, now);
  let results: SearchResult[];
  if (cached) {
    results = cached;
  } else {
    try {
      if (provider === 'searxng') {
        results = await searxng(q, envConfig.search.timeoutMs);
      } else if (provider === 'mock') {
        results = mockSearch(q, card, region, now);
      } else {
        results = [];
      }
      if (results.length === 0) return null;
      cacheSet(sqlite, cacheKey, provider, results, now, envConfig.search.cacheTtlMs);
    } catch {
      // 搜索失败就当作没查到；不让她说“我查一下/搜索失败”，也不阻塞聊天
      return null;
    }
  }
  const snippets = results
    .map((r) => r.snippet.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 3);
  if (snippets.length === 0) return null;
  const block = `【后台信息（你刚看了一眼；只当自己知道；不要说来源/搜索/查了/根据；不要贴结果或标题；不要复述原句）】${snippets.join('；')}`;
  return { query: q, provider, results, block, at: now };
}
