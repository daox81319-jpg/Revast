import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { askVision, PHOTO_PROMPT } from './lib/vision.mjs';
import { rank, triage, scopeFor } from './lib/recommend.mjs';
import { enhanceRank } from './lib/airec.mjs';
import { renderGif, resolveLocalVideo, ffmpegReady, convertImageToJpeg } from './lib/gifserver.mjs';
import { db, DbError } from './lib/db.mjs';

const run = promisify(execFile);

// 加载同目录 .env（不覆盖已有环境变量），研发部署时也可直接用 systemd EnvironmentFile
try {
  for (const line of fs.readFileSync(path.join(import.meta.dirname, '.env'), 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* 没有 .env 就用环境变量 */ }

const PORT = Number(process.env.PORT || 8787);
// 容错：剥掉误配的尾部斜杠与 /api/v1 后缀（providerCall 自拼 /api/v1/... 前缀，重复会 404）
const API_BASE = (process.env.VIDEO_API_BASE || 'https://api.37ae.com').replace(/\/+$/, '').replace(/\/api\/v1$/i, '');
const KEY = process.env.VIDEO_API_KEY || '';
const MODEL = process.env.VIDEO_MODEL || 'doubao-seedance-2-5-260628';
const MATERIAL_KEY = process.env.VIDEO_MATERIAL_KEY || 'SCK_Y';
const ENGINE = process.env.VIDEO_ENGINE || 'seedance';
const WAN_MODEL = process.env.WAN_MODEL || 'wan3.0-video';
// 模型降级链：提交遇「未配置价格」时按序自动切换（运营端价格配置滞后不拦用户）。
// 只在模型族内降级（见 downgradeModel）：seedance ↔ wan 跨族会改变传参格式，引用会对不上。
const MODEL_FALLBACKS = (process.env.VIDEO_MODEL_FALLBACKS ||
  'doubao-seedance-2-5-260628,doubao-seedance-2-0-mini-260615,doubao-seedance-2-0-fast-260128,doubao-seedance-2-0-260128')
  .split(',').map(s => s.trim()).filter(Boolean);
// 生效模型单一来源：引擎只决定初始模型取自哪个配置（wan3 → WAN_MODEL，其余 → VIDEO_MODEL），
// 之后（含降级切换）统一读 ACTIVE_MODEL，payload 与对外展示都用它。
let ACTIVE_MODEL = ENGINE === 'wan3' ? WAN_MODEL : MODEL;
let MODEL_DOWNGRADE = null;    // 进行中的降级探测（并发段提交只触发一次）
// 传参格式由模型族决定（与引擎名无关）：seedance 系列模型走素材库 asset:// 引用；
// 其余模型（wan3.0-video 等）没有素材库概念，照片/视频一律直传公网 URL（不传 assetId）。
const isSeedanceModel = (m) => /seedance/i.test(m || '');
const USES_ASSET_REF = () => isSeedanceModel(ACTIVE_MODEL);
const CHAT_BASE = process.env.CHAT_API_BASE || 'https://www.autodl.art/api/v1';
const CHAT_KEY = process.env.CHAT_API_KEY || '';
const CHAT_MODEL = process.env.CHAT_MODEL || 'DeepSeek-V4.1-Flash';
const PUBLIC_BASE = (process.env.PUBLIC_BASE || `http://127.0.0.1:${PORT}`).replace(/\/$/, '');
const ROOT = path.join(import.meta.dirname, 'public');
let TEMPLATES = [];
let TEMPLATE_MAP = new Map();
let templatesMtime = 0;
function loadTemplates() {
  const f = path.join(ROOT, 'demo-templates.json');
  const m = fs.statSync(f).mtimeMs;
  if (m === templatesMtime) return;
  TEMPLATES = JSON.parse(fs.readFileSync(f, 'utf8')).filter((t) => t.status !== 'offline');
  TEMPLATE_MAP = new Map(TEMPLATES.map((t) => [t.id, t]));
  templatesMtime = m;
}
loadTemplates();
const PHOTO_LIMIT = 10 * 1024 * 1024;
const BODY_LIMIT = 16 * 1024 * 1024;
const TASK_ID = /^cgt-([0-9a-z]+)$/;
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const FFPROBE = FFMPEG.replace(/ffmpeg$/, 'ffprobe') || 'ffprobe';
const OUT_RES = (process.env.WAN_RESOLUTION || '720P').toUpperCase();   // 480P / 720P / 1080P
const OUT_RES_LABEL = OUT_RES.toLowerCase();
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(import.meta.dirname, 'data'));
const TASK_DIR = path.join(DATA_DIR, 'tasks');
fs.mkdirSync(TASK_DIR, { recursive: true });
// 任务与视频资产状态持久化到 MySQL（经 Python 数据服务），不再落 data/tasks/*.json 与 data/video-assets.json。
// 启动时自检数据服务可用性：不可用仅告警不阻断（静态资源/模板/GIF 仍可服务，任务类接口会返回 503）。
db.healthy().then((ok) => console.log(ok ? '[db] 数据服务已连接' : '[db] 警告：数据服务不可用，任务接口将返回 503')).catch(() => {});

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(payload);
}

function readBody(req, limit = BODY_LIMIT) {
  // 超限时不能直接 destroy：连接被 reset 会让 nginx 回 502 的 HTML 页，
  // 前端拿不到 JSON。这里把剩余数据排空，等请求结束后再正常回 413。
  return new Promise((resolve, reject) => {
    let chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (c) => {
      size += c.length;
      if (tooLarge) return;
      if (size > limit) {
        tooLarge = true;
        chunks = [];
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) reject(Object.assign(new Error('BODY_TOO_LARGE'), { code: 413, text: '照片不可超过 10MB。' }));
      else resolve(Buffer.concat(chunks));
    });
    req.on('error', (e) => { if (!tooLarge) reject(e); });
  });
}

function editPrompt(template, scope, seg) {
  const target = template.targetDescription || '视频1中唯一的主要人物';
  const multi = Array.isArray(template.segments) && template.segments.length > 1;
  // 分段生成时每段互不知情，服饰/发型最容易漂移，所以把「身份和服饰以图片1为唯一来源」写死，
  // 并且明确原片里目标A的上装、下装、鞋、发型、配饰都不能保留（半身/头像照也一样，下装由模型按上装风格自洽补全，而不是抄原片）
  const clothing = scope === 'full'
    ? '服饰（上装、下装、鞋）全部以图片1为准。'
    : scope === 'head'
      ? '面容和发型以图片1为准；服饰不抄视频1原有的衣服，上装选与图片1人物气质相符的素色常规款，全程保持同一套。'
      : '面容、发型、上装以图片1为准；下装不抄视频1原有的裤子或裙子，选与上装搭配的素色常规款，全程保持同一套。';
  return [
    '严格编辑视频1。',
    `将视频1中的“${target}”定义为目标A，图片1中的人物定义为新形象B。`,
    '仅将目标A的完整人物形象替换为B，身份来源只使用图片1。',
    clothing,
    '视频1里目标A原有的衣服、裤子、鞋、发型、配饰都不得保留或混入成片。',
    multi ? `这是一条长视频的第 ${seg?.index || 1}/${template.segments.length} 段，各段必须呈现同一个人、同一套服饰和同一发型，不随镜头或时间变化。` : '',
    '保持目标A原有动作、姿态、表情节奏、视线、位置与运动轨迹，不把图片1的姿势复制到视频。',
    '其他人物全部保持原样，不把B复制到配角，不新增或删除人物。',
    '保持视频1原有镜头顺序、切换时点、时长、速度、构图、运镜、背景、道具、文字及光照关系；不新增剧情或全局改风格。',
    '只重建目标A及必要遮挡边界，保留前后遮挡；匹配原片阴影、反射和接触关系。',
    '目标A转身、出画重入及跨镜头后仍为B，面部和服装稳定，不闪烁、不融合、不增生肢体。',
    '输出完整编辑片段，不输出对比拼图、静态照片或分屏。',
  ].filter(Boolean).join('');
}

function validatePhoto(dataUrl) {
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl || '');
  if (!m) return { ok: false, text: '请上传 JPG、PNG 或 WebP 图片。' };
  const bytes = Math.floor((m[2].length * 3) / 4);
  if (bytes > PHOTO_LIMIT) return { ok: false, status: 413, text: '照片不可超过 10MB。' };
  if (!bytes) return { ok: false, status: 400, text: '图片内容为空。' };
  return { ok: true };
}

async function providerCall(pathname, init = {}) {
  const res = await fetch(`${API_BASE}${pathname}`, {
    ...init,
    headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', ...(init.headers || {}) },
    signal: AbortSignal.timeout(120000),
  });
  let body = null, text = '';
  try { text = await res.text(); body = JSON.parse(text); } catch { body = null; }
  return { status: res.status, body, text };
}


const MATERIAL_GROUP = { id: process.env.VIDEO_MATERIAL_GROUP || '' };

// 供应商返回 429「余额耗尽」时，不能笼统报「暂不可用」，要让运营一眼看出是额度问题
function vendorError(r, fallback) {
  const msg = String(r?.body?.message || '');
  if (r?.status === 429 || /balance exhausted/i.test(msg)) {
    return Object.assign(new Error('QUOTA'), { code: 503, text: '生成服务额度已用完，请联系管理员充值后再试。', detail: msg });
  }
  return Object.assign(new Error('UPSTREAM'), { code: 502, text: fallback, detail: msg });
}

async function materialGroup() {
  if (MATERIAL_GROUP.id) return MATERIAL_GROUP.id;
  const r = await providerCall('/api/v1/material/group/create', {
    method: 'POST',
    body: JSON.stringify({ materialKey: MATERIAL_KEY, name: 'RECAST 用户素材', projectName: 'default', groupType: 'AIGC' }),
  });
  const gid = r.body?.data?.groupId;
  if (!gid) throw vendorError(r, '素材库暂不可用，请稍后重试。');
  MATERIAL_GROUP.id = gid;
  return gid;
}

// 把 data URL 转成公网可读地址（供应商提交素材时需要 HTTP URL）
// 主路：自家 TOS（稳定可控，key: recastpic/user/<uuid>）；TOS 异常时回退免费图床 uguu.se
async function publicPhotoUrl(dataUrl) {
  const m = /^data:(image\/[a-zA-Z]+);base64,(.+)$/.exec(dataUrl);
  if (!m) throw Object.assign(new Error('BAD_PHOTO'), { code: 400, text: '图片格式不支持。' });
  const buf = Buffer.from(m[2], 'base64');
  const ext = m[1].split('/')[1] === 'jpeg' ? 'jpg' : m[1].split('/')[1];
  try {
    const r = await db.tosPhotoUrl(dataUrl);
    if (r?.url) return r.url;
  } catch { /* TOS 不可用，走 uguu 兜底 */ }
  const form = new FormData();
  form.append('files[]', new Blob([buf], { type: m[1] }), `recast.${ext}`);
  const res = await fetch('https://uguu.se/upload', { method: 'POST', body: form, signal: AbortSignal.timeout(60000) });
  const body = await res.json().catch(() => null);
  const url = body?.files?.[0]?.url;
  if (!url) throw Object.assign(new Error('PHOTO_HOST_FAILED'), { code: 502, text: '照片上传失败，请重试。' });
  return url;
}

// 把照片登记为虚拟人像素材，拿到 asset id（真人照片必须走这条路，直传会被拦）
async function registerAsset(dataUrl) {
  const groupId = await materialGroup();
  const url = await publicPhotoUrl(dataUrl);
  const r = await providerCall('/api/v1/material/upload', {
    method: 'POST',
    body: JSON.stringify({ materialKey: MATERIAL_KEY, groupId, url, assetType: 'Image', name: 'RECAST photo' }),
  });
  const assetId = r.body?.data?.assetId;
  if (!assetId) throw vendorError(r, '照片登记失败，请重试。');
  return assetId;
}

// 模板分段登记为视频资产：同一分段只登记一次，结果持久化到 MySQL
// （video_assets 表唯一键幂等；template_segments.asset_id 由数据服务顺带回写）
async function registerVideoAsset(seg) {
  if (process.env.VIDEO_ASSET === 'off') return null;
  const cached = await db.getVideoAsset(seg.src).catch(() => null);
  if (cached) return cached;
  const groupId = await materialGroup();
  const r = await providerCall('/api/v1/material/upload', {
    method: 'POST',
    body: JSON.stringify({ materialKey: MATERIAL_KEY, groupId, url: seg.src, assetType: 'Video', name: `RECAST segment ${seg.url || ''}` }),
  });
  const assetId = r.body?.data?.assetId;
  if (!assetId) { console.log('视频素材登记未成功，回退直传：', r.status, (r.text || '').slice(0, 200)); return null; }
  const assetUri = `asset://${assetId}`;
  // 并发下另一实例可能已登记，registerVideoAsset 会返回库内已有值（幂等）
  return await db.registerVideoAsset(seg.src, assetUri, assetId).catch(() => assetUri);
}


const captionCache = new Map();

async function makeCaption(template) {
  if (captionCache.has(template.id)) return captionCache.get(template.id);
  const fallback = {
    title: template.originalCaption || template.title,
    body: '这一次，换我上场。',
    tags: '#RECAST #换上你自己 #短视频',
  };
  if (!CHAT_KEY) return fallback;
  try {
    const prompt = [
      '你是短视频文案编辑，语气克制、有画面感，不煽情、不用叹号堆叠。',
      `视频主题：${template.title}（${template.category}），原片氛围：${template.originalCaption || ''}`,
      '输出严格三行，不要解释：',
      '第一行：标题，不超过 12 字',
      '第二行：正文，不超过 40 字，可以是一句画面白描',
      '第三行：三个话题标签，用空格分隔，以 # 开头',
    ].join('\n');
    const res = await fetch(`${CHAT_BASE}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${CHAT_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: CHAT_MODEL, messages: [{ role: 'user', content: prompt }], max_tokens: 900, temperature: 0.9 }),
      signal: AbortSignal.timeout(60000),
    });
    const data = await res.json().catch(() => null);
    const text = data?.choices?.[0]?.message?.content || '';
    const lines = text.split('\n').map((l) => l.replace(/^\s*(标题|正文|标签)[:：]\s*/, '').trim()).filter(Boolean);
    if (lines.length >= 2) {
      const out = { title: lines[0].slice(0, 20), body: lines[1].slice(0, 80), tags: (lines[2] || fallback.tags).slice(0, 60) };
      captionCache.set(template.id, out);
      return out;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

// 一个分段 = 一个供应商任务。参考视频地址优先用模板里预先签名的公网地址（供应商只能拉公网）
function segmentSources(template) {
  if (Array.isArray(template.segments) && template.segments.length) {
    return template.segments.map((s) => ({ ...s, src: s.remote || `${PUBLIC_BASE}/${s.url}` }));
  }
  const isRemote = /^https?:\/\//.test(template.video || '');
  return [{ index: 1, start: 0, duration: Number(template.duration) || 5, url: template.video, src: isRemote ? template.video : `${PUBLIC_BASE}/${template.video}` }];
}

// wan3（万相 3.0）走另一套字段：input.media 数组 + parameters，且必须显式给秒数（不支持 -1 跟随原片）。
// 参考视频必须是供应商能拉的公网地址，所以只能用分段的 remote，不能用本地相对路径。
function wan3Payload(template, scope, photoRef, videoUrl, requestId, seg) {
  // 官方硬规则：有视频输入时「输入总时长 + 输出时长 ≤ 30s」，所以不能写死 5 秒，
  // 用 -1（智能时长）让模型跟随参考视频长度；分段已限制在 15s 内，不会越界。
  // 提示词里「图1 / 视频1」是万相全能参考的指代约定，所以把 seedance 的「图片1」换成「图1」。
  const prompt = editPrompt(template, scope, seg).replace(/图片1/g, '图1');
  return {
    model: ACTIVE_MODEL,
    taskType: 2,
    requestId,
    params: {
      input: {
        prompt,
        media: [
          { type: 'reference_image', url: photoRef },
          { type: 'reference_video', url: videoUrl },
        ],
      },
      parameters: {
        resolution: process.env.WAN_RESOLUTION || '720P',
        ratio: 'adaptive',
        duration: -1,
        audio: false,          // 音轨由服务端拼接时铺回原片 BGM
        prompt_extend: false,  // 编辑任务要精确控制，不让模型改写提示词
      },
    },
  };
}

function seedancePayload(template, scope, photoRef, videoUrl, requestId, seg) {
  return {
    model: ACTIVE_MODEL,
    materialKey: MATERIAL_KEY,
    taskType: 2,
    requestId,
    params: {
      content: [
        { type: 'text', text: editPrompt(template, scope, seg) },
        { type: 'image_url', image_url: { url: photoRef }, role: 'reference_image' },
        { type: 'video_url', video_url: { url: videoUrl }, role: 'reference_video' },
      ],
      resolution: OUT_RES_LABEL,
      ratio: 'adaptive',
      duration: -1, // 视频编辑：跟随参考视频时长（实测 10s/20s 原样输出），不能写死秒数
      generate_audio: false, // 音轨由服务端拼接时用原片 BGM 铺回，避免模型重配音乐
    },
  };
}

async function submitSegment(template, scope, photoRef, seg, requestId) {
  // 传参格式按模型族判定（与引擎名无关）：
  // - seedance 系列模型：抖音原片都是真人出镜，供应商会对参考视频做真人检测（CONTENT_VIOLATION:
  //   may contain real person），先把分段登记为素材库资产用 asset:// 引用，登记失败退回直传 URL；
  // - 其余模型（wan3.0-video 等）：没有素材库概念，参考视频必须直接给公网 URL。
  const videoRef = USES_ASSET_REF()
    ? (await registerVideoAsset(seg).catch(() => null)) || seg.src
    : seg.src;
  if (!USES_ASSET_REF() && !/^https?:\/\//.test(videoRef)) {
    throw Object.assign(new Error('NEEDS_PUBLIC_VIDEO'), { code: 502, text: `模板分段缺少公网地址，${ACTIVE_MODEL} 无法拉取参考视频。` });
  }
  // 单段提交：按当前生效模型构造 payload 并提交，返回 { upstream, rawId }
  const submitOnce = async () => {
    const payload = USES_ASSET_REF()
      ? seedancePayload(template, scope, photoRef, videoRef, requestId, seg)
      : wan3Payload(template, scope, photoRef, videoRef, requestId, seg);
    const upstream = await providerCall('/api/v1/tasks/submit', { method: 'POST', body: JSON.stringify(payload) });
    const rawId = /"taskId"\s*:\s*(\d+)/.exec(upstream.text || '')?.[1]; // 18 位数字，JSON.parse 会丢精度
    return { upstream, rawId };
  };
  let { upstream, rawId } = await submitOnce();
  // 模型未配置价格：单飞降级探测（第一个触发者用自己的段逐个候选重试，其余等待后重放）
  if (!rawId && /未配置价格|价格方案|price.*(plan|config)/i.test(String(upstream.body?.message))) {
    const failedModel = ACTIVE_MODEL;
    const picked = await downgradeModel(async (model) => {
      ACTIVE_MODEL = model;
      console.log(`[model] ${failedModel} 未配置价格，降级尝试 ${model}`);
      const r = await submitOnce();
      return Boolean(r.rawId);
    });
    if (picked) ({ upstream, rawId } = await submitOnce());
  }
  if (upstream.status !== 200 || !rawId) {
    if (upstream.status === 429 || /balance exhausted/i.test(String(upstream.body?.message))) throw vendorError(upstream, '');
    if (upstream.status === 403 && /is not allowed for this token/i.test(String(upstream.body?.message))) {
      throw Object.assign(new Error('MODEL_NOT_ALLOWED'), { code: 503, text: `当前密钥未开通 ${ACTIVE_MODEL}，需要找 37ae 加白名单。`, detail: upstream.body });
    }
    if (/未配置价格|价格方案/i.test(String(upstream.body?.message))) {
      throw Object.assign(new Error('MODEL_NO_PRICE'), { code: 503, text: `模型 ${ACTIVE_MODEL} 未配置价格方案（备选也已尝试），请检查 VIDEO_MODEL / WAN_MODEL 配置或联系运营端。`, detail: upstream.body });
    }
    const message = upstream.body?.message || upstream.body?.error || '生成服务暂不可用。';
    throw Object.assign(new Error(message), { code: 502, text: `提交失败：${message}`, detail: upstream.body });
  }
  return rawId;
}


// 模型降级（单飞）：并发多段同时撞价格错误时，只有第一个真正逐个候选重试；
// 其余段等待结果，拿到可用模型后自行重放。全部候选失败返回 null。
async function downgradeModel(trySubmit) {
  if (!MODEL_DOWNGRADE) {
    MODEL_DOWNGRADE = (async () => {
      const original = ACTIVE_MODEL;
      // 只在模型族内降级：跨族（seedance ↔ wan）会改变传参格式（asset:// ↔ 公网 URL），
      // 已按原格式准备的照片/视频引用会对不上，宁可失败也不跨族切。
      const seedanceFamily = isSeedanceModel(original);
      const candidates = MODEL_FALLBACKS.filter((c) => c !== original && isSeedanceModel(c) === seedanceFamily);
      for (const cand of candidates) {
        try {
          if (await trySubmit(cand)) {
            console.log(`[model] 生效模型切换：${original} -> ${ACTIVE_MODEL}`);
            return ACTIVE_MODEL;
          }
        } catch { /* 候选提交异常（网络等），试下一个 */ }
      }
      ACTIVE_MODEL = original; // 全部失败，回滚
      return null;
    })().finally(() => { MODEL_DOWNGRADE = null; });
  }
  return MODEL_DOWNGRADE;
}


// 照片分诊：视觉模型打标 → 排序。任何一步失败都回退到热榜顺序，绝不拦用户
async function analyzePhoto(req, res) {
  loadTemplates();
  const raw = await readBody(req);
  let input;
  try { input = JSON.parse(raw.toString('utf8')); } catch { return json(res, 400, { error: '请求格式不正确。', code: 'INVALID_JSON' }); }
  const photo = validatePhoto(input.photoDataUrl);
  if (!photo.ok) return json(res, photo.status || 400, { error: photo.text, code: 'INVALID_PHOTO' });
  let analysis = null;
  try { analysis = await askVision([input.photoDataUrl], PHOTO_PROMPT); } catch (e) { console.log('照片分析失败，回退热榜：', e.message); }
  // 规则预筛 + AI 精排（AI 挂了自动回退纯规则，详见 lib/airec.mjs）
  const r = await enhanceRank(TEMPLATES, analysis);
  return json(res, 200, { analysis, scope: scopeFor(analysis), ...r });
}

// 浏览器解不了的图片兜底：前端把原文件 POST 过来，ffmpeg 转成 JPEG 再返回
async function convertPhoto(req, res) {
  const type = String(req.headers['content-type'] || '');
  if (!/^application\/octet-stream|^image\//.test(type)) {
    return json(res, 415, { error: '请以二进制上传图片。', code: 'UNSUPPORTED_TYPE' });
  }
  const body = await readBody(req, 40 * 1024 * 1024);
  const jpg = await convertImageToJpeg(body);
  res.writeHead(200, {
    'content-type': 'image/jpeg',
    'content-length': jpg.length,
    'cache-control': 'no-store',
    'x-photo-bytes': String(jpg.length),
  });
  res.end(jpg);
}

async function createTask(req, res) {
  loadTemplates();
  const raw = await readBody(req);
  let input;
  try { input = JSON.parse(raw.toString('utf8')); } catch { return json(res, 400, { error: '请求格式不正确。', code: 'INVALID_JSON' }); }
  const template = TEMPLATE_MAP.get(input.templateId);
  if (!template) return json(res, 400, { error: '模板不存在。', code: 'TEMPLATE_UNAVAILABLE' });
  const photo = validatePhoto(input.photoDataUrl);
  if (!photo.ok) return json(res, photo.status || 400, { error: photo.text, code: 'INVALID_PHOTO' });
  if (!KEY) return json(res, 503, { error: '生成服务未配置。', code: 'NOT_CONFIGURED' });

  const requestId = String(input.requestId || crypto.randomUUID());
  const scope = input.scope || 'full';
  const segs = segmentSources(template);
  let assetId, photoRef;
  try {
    if (USES_ASSET_REF()) {
      assetId = await registerAsset(input.photoDataUrl);
      photoRef = `asset://${assetId}`;
    } else {
      // 非 seedance 模型（wan3.0-video 等）的 media.url 只认 http(s)，不认素材库 asset://，照片直接转公网 URL
      photoRef = await publicPhotoUrl(input.photoDataUrl);
    }
  } catch (err) {
    return json(res, err.code || 502, { error: err.text || '照片登记失败。', code: err.code === 503 ? 'QUOTA_EXHAUSTED' : 'ASSET_FAILED' });
  }

  // 分段并行提交；任何一段提交失败，整单失败（已提交的段由供应商自行跑完，不重复提交）
  const segments = [];
  try {
    for (const seg of segs) {
      const providerId = await submitSegment(template, scope, photoRef, seg, `${requestId}-${seg.index}`);
      segments.push({ index: seg.index, start: seg.start, duration: seg.duration, providerId, status: 'QUEUED' });
    }
  } catch (err) {
    const code = err.message === 'QUOTA' ? 'QUOTA_EXHAUSTED' : err.message === 'MODEL_NOT_ALLOWED' ? 'MODEL_NOT_ALLOWED' : 'SUBMIT_FAILED';
    return json(res, err.message === 'QUOTA' || err.message === 'MODEL_NOT_ALLOWED' ? 503 : 502, { error: err.text || '提交失败。', code, detail: err.detail });
  }

  const id = segments.length === 1 ? segments[0].providerId : `m${segments[0].providerId}`;
  const token = crypto.randomBytes(18).toString('base64url');
  try {
    await db.createTask({
      id, token, templateId: template.id, engine: ENGINE, scope, resolution: OUT_RES_LABEL,
      assetId: assetId || '', photoUrl: USES_ASSET_REF() ? '' : photoRef, segments,
    });
  } catch (e) {
    console.error('[db] 建任务失败：', e.message);
    return json(res, 503, { error: '任务暂存失败，请稍后重试。', code: 'DB_UNAVAILABLE' });
  }
  return json(res, 201, { id: `cgt-${id}`, token, state: 'queued', kind: 'subject-swap', resolution: OUT_RES_LABEL, segments: segments.length, duration: template.duration });
}

const STATE_MAP = { QUEUED: 'queued', CALLING: 'running', VENDOR_PENDING: 'running', RUNNING: 'running', SUCCESS: 'succeeded', FAILED: 'failed' };

async function refreshSegment(seg) {
  if (seg.status === 'SUCCESS' || seg.status === 'FAILED') return;
  const upstream = await providerCall(`/api/v1/tasks/query/${seg.providerId}`, { method: 'GET' });
  const d = upstream.body?.data;
  if (upstream.status !== 200 || !d) throw Object.assign(new Error('QUERY_FAILED'), { code: 502 });
  seg.status = d.status;
  const artifacts = d.result?.artifacts || d.result?.videos || [];
  // wan3 把地址放在 result.video.url；seedance 放在 result.artifacts[].url
  seg.videoUrl = artifacts[0]?.url || d.result?.video?.url || d.result?.video_url || d.result?.url || seg.videoUrl;
  if (d.result?.usage) seg.usage = d.result.usage;
  if (d.status === 'FAILED') { seg.error = d.errorMessage || '生成未完成。'; seg.errorCode = d.errorCode || 'VENDOR_ERROR'; }
}

async function probeSize(file) {
  const pick = (txt) => {
    const m = /(?:,\s*|\s)(\d{2,4})x(\d{2,4})/.exec(String(txt || ''));
    if (!m) return null;
    const w = Number(m[1]); const h = Number(m[2]);
    if (!w || !h) return null;
    return { w: w - (w % 2), h: h - (h % 2) };
  };
  try {
    const { stdout } = await run(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file], { maxBuffer: 1 << 20 });
    const m = /(\d+)\D+(\d+)/.exec(String(stdout || ''));
    if (m) return { w: Number(m[1]) - (Number(m[1]) % 2), h: Number(m[2]) - (Number(m[2]) % 2) };
  } catch { /* 没有 ffprobe 就走下面的 ffmpeg 兜底 */ }
  try {
    await run(FFMPEG, ['-hide_banner', '-i', file], { maxBuffer: 1 << 20 });
  } catch (e) {
    const size = pick(e && e.stderr);
    if (size) return size;
  }
  return { w: 720, h: 1280 };
}

async function download(url, file) {
  const r = await fetch(url, { signal: AbortSignal.timeout(180000) });
  if (!r.ok) throw new Error(`下载失败 ${r.status}`);
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
}

// 拼接：各段成片按顺序 concat（统一 720p/24fps 重编码，消除段间参数差异），再铺回原片音轨，按原片时长截齐。
// 调用前须已 db.claimMerge 抢到锁；成功 db.finishMerge、失败 db.failMerge，DB 为唯一真相。
async function mergeTask(id, t) {
  const template = TEMPLATE_MAP.get(t.templateId);
  const dir = path.join(TASK_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  const parts = [];
  for (const seg of t.segments) {
    const f = path.join(dir, `seg-${seg.index}.mp4`);
    if (!fs.existsSync(f)) await download(seg.videoUrl, f);
    parts.push(f);
  }
  const out = path.join(dir, 'final.mp4');
  const audioSrc = template?.video && !/^https?:/.test(template.video) ? path.join(ROOT, template.video) : null;
  const inputs = parts.flatMap((f) => ['-i', f]);
  // 以第一段的实际分辨率为准：换 480P 时不要又被放大回 720P
  const { w: cw, h: chh } = await probeSize(parts[0]);
  const vf = parts.map((_, i) => `[${i}:v]scale=${cw}:${chh}:force_original_aspect_ratio=decrease,pad=${cw}:${chh}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24[v${i}]`).join(';');
  const concat = `${parts.map((_, i) => `[v${i}]`).join('')}concat=n=${parts.length}:v=1:a=0[v]`;
  const args = ['-y', '-loglevel', 'error', ...inputs];
  if (audioSrc && fs.existsSync(audioSrc)) args.push('-i', audioSrc);
  args.push('-filter_complex', `${vf};${concat}`, '-map', '[v]');
  if (audioSrc && fs.existsSync(audioSrc)) args.push('-map', `${parts.length}:a?`, '-c:a', 'aac', '-b:a', '128k', '-shortest');
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out);
  await run(FFMPEG, args, { maxBuffer: 1 << 24 });
  // 成片持久化到 TOS：final_file 存公网 URL，跨实例可见、容器重建不丢；
  // TOS 异常时退回本地路径（单实例内自洽），不阻断任务完成。
  let finalRef = out;
  try {
    const key = `${process.env.TOS_VIDEO_KEY || 'recastvideo'}/gen/${id}.mp4`;
    finalRef = await db.tosUpload(fs.readFileSync(out), key);
  } catch (e) {
    console.error('[merge] TOS 上传失败，退回本地路径：', e.message);
  }
  await db.finishMerge(id, finalRef);
  t.finalFile = finalRef;
  t.mergedAt = Date.now();
}

async function queryTask(res, cgtId, token) {
  const m = TASK_ID.exec(cgtId);
  if (!m) return json(res, 404, { error: '任务不存在。', code: 'TASK_NOT_FOUND' });
  const id = m[1];
  let local;
  try { local = await db.getTask(id); }
  catch (e) { return json(res, 503, { error: '任务查询暂时不可用。', code: 'DB_UNAVAILABLE' }); }
  if (!local || local.token !== token) return json(res, 403, { error: '任务凭证无效。', code: 'INVALID_TASK_TOKEN' });
  // 兼容旧版单段任务（没有 segments 字段）
  if (!local.segments) local.segments = [{ index: 1, providerId: id, status: 'QUEUED' }];
  const segs = local.segments;
  const body = { id: cgtId, kind: 'subject-swap', resolution: OUT_RES_LABEL, silent: false, segments: segs.length,
    vendorStatus: segs.map((s) => s.status).join(',') };
  // 拼接已失败（DB 记录的 mergeError）→ 直接报失败，不重试
  if (local.mergeError) return json(res, 200, { ...body, state: 'failed', code: 'MERGE_FAILED', error: '分段已生成，拼接失败：' + local.mergeError });
  try {
    await Promise.all(segs.map(refreshSegment));
  } catch {
    return json(res, 502, { error: '状态查询暂时不可用。', code: 'QUERY_FAILED' });
  }
  try { await db.updateSegments(id, segs); } catch { /* 段状态回写失败不阻断响应 */ }
  const done = segs.filter((s) => s.status === 'SUCCESS').length;
  const failed = segs.find((s) => s.status === 'FAILED');
  body.segmentsDone = done;
  if (failed) {
    try { await db.patchTask(id, { state: 'failed' }); } catch { /* 标记失败不影响响应 */ }
    const realPerson = /real person/i.test(failed.error || '');
    return json(res, 200, { ...body, state: 'failed', code: failed.errorCode,
      error: realPerson ? `第 ${failed.index} 段被供应商判定原片含真人，已拒绝生成。` : `第 ${failed.index}/${segs.length} 段失败：${failed.error}` });
  }
  if (done < segs.length) {
    const running = segs.some((s) => STATE_MAP[s.status] === 'running') || done > 0;
    try { await db.patchTask(id, { state: running ? 'running' : 'queued' }); } catch { /* 状态回写失败不阻断 */ }
    return json(res, 200, { ...body, state: running ? 'running' : 'queued' });
  }
  // 全部段完成 → 拼接（DB 抢锁，多实例只一个执行；未抢到的返回 running/merging）
  // final_file 为 http(s)（TOS 持久化）时任何实例都可直接判完成；本地路径仅在文件所在实例可见
  const finalReady = Boolean(local.finalFile) && (/^https?:/.test(local.finalFile) || fs.existsSync(local.finalFile));
  if (!finalReady) {
    const claimed = await db.claimMerge(id).catch(() => false);
    if (claimed) {
      mergeTask(id, local).catch((err) => {
        const msg = String(err && err.message || err);
        db.failMerge(id, msg).catch(() => {});
      });
    }
    return json(res, 200, { ...body, state: 'running', merging: true });
  }
  return json(res, 200, { ...body, state: 'succeeded', videoUrl: `api/tasks/${cgtId}/video?token=${encodeURIComponent(token)}` });
}

// 后台推进：不依赖用户页面开着。段一完成就下载并拼接，用户回来直接看成片。
// 任务列表来自 DB（state IN queued/running/merging 且 2h 内），多实例各自推进、DB 抢锁防重复拼接。
setInterval(() => {
  (async () => {
    let list;
    try { list = await db.listActiveTasks(7200); } catch { /* 数据服务抖动，本轮跳过 */ return; }
    for (const t of list) {
      if (!Array.isArray(t.segments) || t.finalFile) continue;
      if (t.segments.some((s) => s.status === 'FAILED')) continue;
      try {
        for (const seg of t.segments) await refreshSegment(seg);
        await db.updateSegments(t.id, t.segments);
        const done = t.segments.every((s) => s.status === 'SUCCESS');
        const out = path.join(TASK_DIR, t.id, 'final.mp4');
        if (done && !fs.existsSync(out)) {
          const claimed = await db.claimMerge(t.id).catch(() => false);
          if (claimed) {
            mergeTask(t.id, t).catch((err) => {
              const msg = String(err && err.message || err);
              db.failMerge(t.id, msg).catch(() => {});
            });
          }
        }
      } catch { /* 单次网络抖动忽略，下一轮继续 */ }
    }
  })();
}, 15000).unref();

async function proxyVideo(req, res, cgtId, token) {
  const m = TASK_ID.exec(cgtId);
  if (!m) return json(res, 404, { error: '任务不存在。', code: 'TASK_NOT_FOUND' });
  let local;
  try { local = await db.getTask(m[1]); }
  catch { return json(res, 503, { error: '任务查询暂时不可用。', code: 'DB_UNAVAILABLE' }); }
  if (!local || local.token !== token || !local.finalFile) return json(res, 409, { error: '视频尚未生成完成。', code: 'VIDEO_NOT_READY' });
  // 成片在 TOS（http URL）：302 到公网地址，任何实例都能发；download 参数映射为 TOS 的响应头覆盖
  if (/^https?:/.test(local.finalFile)) {
    let u = local.finalFile;
    if (new URL(req.url, 'http://x').searchParams.get('download')) {
      u += (u.includes('?') ? '&' : '?') + 'response-content-disposition=' +
        encodeURIComponent('attachment; filename="RECAST.mp4"');
    }
    res.writeHead(302, { location: u, 'cache-control': 'no-store' });
    return res.end();
  }
  if (!fs.existsSync(local.finalFile)) return json(res, 409, { error: '视频尚未生成完成。', code: 'VIDEO_NOT_READY' });
  const stat = fs.statSync(local.finalFile);
  const headers = { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  if (new URL(req.url, 'http://x').searchParams.get('download')) headers['content-disposition'] = 'attachment; filename="RECAST.mp4"';
  const r = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (r) {
    const start = r[1] ? Number(r[1]) : 0;
    const end = r[2] ? Number(r[2]) : stat.size - 1;
    res.writeHead(206, { ...headers, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${stat.size}` });
    return fs.createReadStream(local.finalFile, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'content-length': stat.size });
  fs.createReadStream(local.finalFile).pipe(res);
}

const gzipCache = new Map(); // 文本资源压缩结果缓存，key 带 mtime 自动失效
const GZIP_TYPES = new Set(['.js', '.mjs', '.css', '.html', '.json', '.svg', '.txt']);
function gzipped(file, stat) {
  const key = `${file}:${stat.mtimeMs}:${stat.size}`;
  const hit = gzipCache.get(key);
  if (hit) return hit;
  const buf = zlib.gzipSync(fs.readFileSync(file), { level: 6 });
  gzipCache.set(key, buf);
  if (gzipCache.size > 40) gzipCache.delete(gzipCache.keys().next().value);
  return buf;
}
function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath.split('?')[0]);
  if (rel === '/' || rel === '') rel = '/studio.html';
  if (rel === '/studio') rel = '/studio.html';
  if (rel === '/favicon.ico') rel = '/favicon.svg'; // 浏览器自动请求，实际图标是 svg
  const full = path.join(ROOT, path.normalize(rel).replace(/^(\.[.][/\\])+/, ''));
  // 妙搭文件地址本地无法反代时，回退到线上同路径
  if (!fs.existsSync(full) && rel.startsWith('/spark/')) {
    res.writeHead(302, { location: `https://wvixbzgc0u7.feishu.link${rel}` });
    return res.end();
  }
  const file = full;
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }
  const ext = path.extname(file).toLowerCase();
  const stat = fs.statSync(file);
  const headers = { 'content-type': MIME[ext] || 'application/octet-stream', 'content-length': stat.size, 'cache-control': 'no-cache' };
  const wantsGzip = GZIP_TYPES.has(ext) && stat.size > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  if (wantsGzip) {
    const gz = gzipped(file, stat);
    res.writeHead(200, { ...headers, 'content-encoding': 'gzip', 'content-length': gz.length, vary: 'accept-encoding' });
    return res.end(req.method === 'HEAD' ? undefined : gz);
  }
  if (req.method === 'HEAD') { res.writeHead(200, headers); return res.end(); }
  if (ext === '.mp4' && req.headers.range) {
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range);
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Number(m[2]) : stat.size - 1;
      res.writeHead(206, { ...headers, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${stat.size}`, 'accept-ranges': 'bytes' });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
  }
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
}

async function memeGif(req, res) {
  const raw = await readBody(req, 64 * 1024);
  let body;
  try { body = JSON.parse(raw.toString('utf8') || '{}'); } catch { return json(res, 400, { error: '参数不是合法 JSON。', code: 'BAD_JSON' }); }
  const file = resolveLocalVideo(ROOT, body.src);
  if (!file) return json(res, 400, { error: '只支持本站片段。', code: 'BAD_SRC' });
  const started = Date.now();
  const gifDims=(buf)=>({width:buf.length>10?buf.readUInt16LE(6):0,height:buf.length>10?buf.readUInt16LE(8):0});
  const { buffer, key, cached, width, height } = await renderGif({
    file,
    start: Number(body.start) || 0,
    duration: Math.min(4, Math.max(1, Number(body.duration) || 2.1)),
    text: body.text, pos: body.pos, mode: body.mode, tone: body.tone,
    width: Number(body.width) || undefined, fps: 14,
  });
  res.writeHead(200, {
    'content-type': 'image/gif',
    'content-length': buffer.length,
    'cache-control': 'public, max-age=86400',
    'x-gif-cache': cached ? 'hit' : 'miss',
    'x-gif-ms': String(Date.now() - started),
    'x-gif-size': String(buffer.length),
    'x-gif-dims': width ? `${width}x${height}` : (() => { const d = gifDims(buffer); return `${d.width}x${d.height}`; })(),
    'x-gif-key': key,
  });
  res.end(buffer);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;
  try {
    if (p === '/api/config') {
      return json(res, 200, {
        configured: Boolean(KEY), engine: ENGINE, model: ACTIVE_MODEL, resolution: OUT_RES_LABEL, maxPhotoBytes: PHOTO_LIMIT,
        kind: 'subject-swap', supportsRealPerson: true, signInRequired: false, segmentMax: 15, longVideo: true,
      });
    }
    if (p === '/api/templates') { loadTemplates(); return json(res, 200, TEMPLATES); }
    if (p === '/api/analyze' && req.method === 'POST') return await analyzePhoto(req, res);
    if (p === '/api/caption') {
      const template = TEMPLATE_MAP.get(url.searchParams.get('templateId') || '');
      if (!template) return json(res, 404, { error: '模板不存在。', code: 'TEMPLATE_UNAVAILABLE' });
      return json(res, 200, await makeCaption(template));
    }
    if (p === '/api/gif' && req.method === 'POST') return await memeGif(req, res);
    if (p === '/api/photo' && req.method === 'POST') return await convertPhoto(req, res);
    if (p === '/api/gif/status') return json(res, 200, { ready: ffmpegReady() });
    if (p === '/api/tasks' && req.method === 'POST') return await createTask(req, res);
    const q = /^\/api\/tasks\/(cgt-[A-Za-z0-9_-]+)$/.exec(p);
    if (q && req.method === 'GET') {
      const token = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
      return await queryTask(res, q[1], token);
    }
    const v = /^\/api\/tasks\/(cgt-[A-Za-z0-9_-]+)\/video$/.exec(p);
    if (v && (req.method === 'GET' || req.method === 'HEAD')) {
      const token = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1] || url.searchParams.get('token');
      return await proxyVideo(req, res, v[1], token);
    }
    if (p.startsWith('/api/')) return json(res, 404, { error: 'Not found', code: 'NOT_FOUND' });
    return serveStatic(req, res, url.pathname);
  } catch (err) {
    console.error('[api]', req.method, p, err && err.message);
    const status = err.code === 413 ? 413 : 500;
    const code = err.code === 413 ? 'BODY_TOO_LARGE' : err.code === 503 ? 'QUOTA_EXHAUSTED' : err.code === 502 ? 'UPSTREAM_ERROR' : 'INTERNAL_ERROR';
    const httpCode = typeof err.code === 'number' && err.code >= 400 && err.code <= 599 ? err.code : status;
    if (res.headersSent) return res.end();
    return json(res, httpCode, { error: err.text || err.message || '服务异常。', code });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`RECAST listening on http://127.0.0.1:${PORT}  public=${PUBLIC_BASE}  engine=${ENGINE}  model=${ACTIVE_MODEL}  key=${KEY ? 'set' : 'MISSING'}`);
});
