// AI 精排层：规则预筛 → 大模型重排并写推荐理由。
// 设计原则：
// 1. 规则排序（recommend.mjs）永远先跑，作为候选池和兜底；
// 2. 只有带人物特征的分析才值得 AI 个性化，无人脸/宠物/未知直接回退热榜；
// 3. AI 超时/报错/返回不可解析 → 静默回退规则排序，绝不拦用户；
// 4. 同一照片（分析 + 候选集不变）命中缓存，20 分钟内不重复调模型。
import crypto from 'node:crypto';
import { rank } from './recommend.mjs';

const BASE = () => (process.env.CHAT_API_BASE || 'https://www.autodl.art/api/v1').replace(/\/+$/, '');
const KEY = () => process.env.CHAT_API_KEY || '';
const MODEL = () => process.env.RANK_MODEL || process.env.CHAT_MODEL || 'DeepSeek-V4.1-Flash';

const CANDIDATES = 16;  // 预筛进 LLM 的候选数（模板扩到 200 条时也不会炸 prompt）
const PICKS = 10;      // LLM 挑出的条数
const TIMEOUT = 8000;  // 超过就回退，用户不该等
const TTL = 20 * 60 * 1000;

const cache = new Map();

async function askText(prompt) {
  const url = BASE() + '/chat/completions';
  const res = await fetch(url, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + KEY(), 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL(), messages: [{ role: 'user', content: prompt }], max_tokens: 900, temperature: 0.2 }),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const data = await res.json().catch(() => null);
  const text = (data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) throw new Error('排序模型未返回 JSON: ' + text.slice(0, 120));
  const j = JSON.parse(m[0]);
  const picks = Array.isArray(j.picks) ? j.picks : [];
  const seen = new Set();
  const out = [];
  for (const p of picks) {
    if (!p || typeof p.id !== 'string' || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push({ id: p.id, reason: String(p.reason || '').replace(/[\n\r]/g, ' ').slice(0, 60) });
    if (out.length >= PICKS) break;
  }
  return out;
}

function buildPrompt(analysis, cands) {
  return [
    '你是短视频选片教练。用户上传了一张照片，系统已对照片做了分析；下面是按规则从模板库预筛出的候选视频。',
    '请判断「把这张照片里的人换进每条视频，效果好不好、稳不稳」，重排并选出最合适的至多 ' + PICKS + ' 条。',
    '',
    '照片分析（JSON）：' + JSON.stringify(analysis),
    '',
    '候选视频（JSON 数组，字段含义：title 标题 / category 分类 / duration 秒 / gender 主角性别 / framing 取景 / motion 动作幅度 / likes 点赞 / target 原片主角外观）：',
    JSON.stringify(cands),
    '',
    '硬规则：',
    '- 照片 gender 不是 unknown 时性别必须一致，不一致的不要选；',
    '- sharpness<=3 或 face_ratio<15（模糊/脸小/清晰度一般）时，优先 motion=low、duration<=15、framing 为 closeup/half_body 的；',
    '- 取景要匹配：closeup 照片避开 full_body 大幅动作，full_body 照片才推全身舞，half_body 适合上半身动作；',
    '- 热度只是小幅参考，不匹配的高热度视频靠后；',
    '- target 是原片主角外观，只用于判断风格气质，不要脑补照片里人物的穿着；',
    '',
    '只输出 JSON，不要任何解释：',
    '格式：{"picks":[{"id":"候选里的id","reason":"一句中文理由，要点出这张照片的具体情况（取景/清晰度/性别/气质），不超过26字"}]}',
    'picks 按合适程度从高到低排列。',
  ].join('\n');
}

// 返回结构与 rank() 一致（order/note/verdict/personalized），额外带 ai 标记；失败时返回纯规则结果。
export async function enhanceRank(templates, analysis) {
  const rule = rank(templates, analysis);
  if (!analysis || ['no_person', 'pet', 'unknown'].includes(rule.verdict)) return rule;
  if (!KEY()) return rule;

  const top = rule.order.slice(0, CANDIDATES);
  const key = crypto.createHash('sha1').update(JSON.stringify({ a: analysis, ids: top.map((o) => o.id) })).digest('hex');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.ts < TTL) return hit.result;

  try {
    const byId = new Map(templates.map((t) => [t.id, t]));
    const cands = top.map((o) => byId.get(o.id)).filter(Boolean).map((t) => ({
      id: t.id, title: t.title, category: t.category, duration: t.duration,
      gender: t.gender, framing: t.framing, motion: t.motion,
      likes: t.likes, target: t.targetDescription,
    }));
    const picks = await askText(buildPrompt(analysis, cands));
    if (!picks.length) return rule;

    const aiIds = new Set(picks.map((p) => p.id));
    const order = [
      ...picks.filter((p) => byId.has(p.id)).map((p, i) => ({ id: p.id, score: 100 - i, reason: p.reason, ai: true })),
      ...rule.order.filter((o) => !aiIds.has(o.id)),
    ];
    const result = { ...rule, order, personalized: true, ai: true };
    cache.set(key, { ts: Date.now(), result });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return result;
  } catch (e) {
    console.log('AI 精排失败，回退规则排序：', e.message);
    return rule;
  }
}
