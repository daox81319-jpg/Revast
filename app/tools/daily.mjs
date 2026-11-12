#!/usr/bin/env node
/**
 * 每日采集 + 更新（本地、服务器通用）
 *
 *   node tools/daily.mjs            # 完整流程
 *   node tools/daily.mjs --dry      # 只抓取和筛选，不改线上模板
 *
 * 流程：热榜/热点页/话题页抓候选 → 规则初筛 → 下载 → 抽帧交给视觉模型打标
 *       → 转码、封面、切段 → 追加到 demo-templates.json → 过期模板下线
 *
 * 稳定性设计：
 *   - 单实例锁（data/daily.lock），上次没跑完不会叠跑；锁超过 3 小时视为残留自动清除
 *   - 每一步失败只丢该条，不影响其余；抓取彻底失败时保留旧模板，不会清空线上
 *   - 先写临时文件再原子替换 demo-templates.json，服务读到的永远是完整文件
 *   - 日志按天落盘 data/logs/daily-YYYY-MM-DD.log，失败可选推送飞书机器人（DAILY_WEBHOOK）
 *   - 服务端按 mtime 热加载模板，更新后不用重启
 */
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { askVision, TEMPLATE_PROMPT } from '../lib/vision.mjs';

const APP = path.join(import.meta.dirname, '..');
try { // 读取 .env，和 server.mjs 一致
  for (const line of fs.readFileSync(path.join(APP, '.env'), 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* 无 .env */ }

const DRY = process.argv.includes('--dry');
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
// 分段公网地址前缀：默认应用服务器 80 端口自托管（nginx 直接服务 + Range，永不过期）；换 OSS/TOS 只改这一处
const SEGMENT_BASE = (process.env.SEGMENT_BASE || 'http://115.190.137.98').replace(/\/$/, '');
const DATA = path.resolve(process.env.DATA_DIR || path.join(APP, 'data'));
const WORK = path.join(DATA, 'daily');
const TEMPLATES_FILE = path.join(APP, 'public', 'demo-templates.json');
const KEEP_DAYS = Number(process.env.KEEP_DAYS || 14); // 模板在线天数
const MAX_NEW = Number(process.env.DAILY_MAX_NEW || 5); // 每天最多新增
const MAX_TOTAL = Number(process.env.MAX_TEMPLATES || 40); // 线上模板总数上限
const SEG_MAX = Number(process.env.SEG_MAX || 15);
const MIN_LIKES = Number(process.env.MIN_LIKES || 20000);
const today = new Date().toLocaleDateString('sv-SE'); // 本地日期 YYYY-MM-DD（toISOString 是 UTC，北京时间 0 点会算成前一天）
fs.mkdirSync(path.join(DATA, 'logs'), { recursive: true });
fs.mkdirSync(WORK, { recursive: true });
const logFile = path.join(DATA, 'logs', `daily-${today}.log`);
const log = (...a) => { const line = `[${new Date().toLocaleString('zh-CN', { hour12: false })}] ${a.join(' ')}`; console.log(line); fs.appendFileSync(logFile, line + '\n'); };

async function notify(text) {
  if (!process.env.DAILY_WEBHOOK) return;
  await fetch(process.env.DAILY_WEBHOOK, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ msg_type: 'text', content: { text: `[RECAST 每日采集] ${text}` } }) }).catch(() => {});
}

// ---- 单实例锁 ----
const lock = path.join(DATA, 'daily.lock');
if (fs.existsSync(lock) && Date.now() - fs.statSync(lock).mtimeMs < 3 * 3600 * 1000) { log('上一次还在运行，退出'); process.exit(0); }
fs.writeFileSync(lock, String(process.pid));
process.on('exit', () => fs.rmSync(lock, { force: true }));

const ff = (...args) => execFileSync(FFMPEG, ['-y', '-loglevel', 'error', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
function duration(file) {
  try { execFileSync(FFMPEG, ['-i', file], { stdio: 'pipe' }); } catch (e) {
    const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(String(e.stderr));
    if (m) return +m[1] * 3600 + +m[2] * 60 + +m[3];
  }
  throw new Error('读不到时长');
}
const fetchTool = (...args) => spawnSync(process.execPath, [path.join(APP, 'tools', 'douyin-fetch.mjs'), ...args], { env: { ...process.env, OUT: WORK }, encoding: 'utf8', timeout: 25 * 60 * 1000 });

async function main() {
  const existing = fs.existsSync(TEMPLATES_FILE) ? JSON.parse(fs.readFileSync(TEMPLATES_FILE, 'utf8')) : [];
  const have = new Set(existing.map((t) => String(t.id).replace(/^dy-/, '')));

  // 1. 抓候选。最多重试 2 次；彻底失败 → 保留旧模板退出
  let rows = [];
  for (let i = 1; i <= 3 && !rows.length; i++) {
    log(`抓取热榜候选（第 ${i} 次）`);
    const r = fetchTool('discover');
    log((r.stdout || '').split('\n').filter(Boolean).slice(-3).join(' | '), r.error ? String(r.error) : '');
    const f = path.join(WORK, 'candidates.json');
    if (fs.existsSync(f)) rows = JSON.parse(fs.readFileSync(f, 'utf8'));
  }
  if (!rows.length) { log('抓取失败，保留现有模板'); await notify('抓取失败，已保留现有模板，请检查 Chrome 或网络'); process.exit(2); }

  // 2. 规则初筛：未入库、时长 4~60s、点赞达标，按点赞排序，BGM 去重（同 BGM 只留一条）
  const seenMusic = new Set();
  const picks = rows
    .filter((r) => !have.has(r.id) && r.duration >= 4 && r.duration <= 60 && r.likes >= MIN_LIKES)
    .sort((a, b) => b.likes - a.likes)
    .filter((r) => { const k = (r.music || r.id) + '|' + (r.author || ''); if (seenMusic.has(k)) return false; seenMusic.add(k); return true; })
    .slice(0, MAX_NEW * 3); // 多取一些，给视觉筛选留余量
  log(`候选 ${rows.length} 条，初筛后 ${picks.length} 条进入下载`);
  if (!picks.length) { log('今天没有新的合格视频'); return finish(existing, []); }

  // 3. 下载
  fetchTool('download', ...picks.map((p) => p.id));
  const meta = new Map((JSON.parse(fs.readFileSync(path.join(WORK, 'raw', 'meta.json'), 'utf8')) || []).map((m) => [m.id, m]));

  // 4. 视觉打标 + 转码切段
  const added = [];
  for (const p of picks) {
    if (added.length >= MAX_NEW) break;
    const src = path.join(WORK, 'raw', `${p.id}.mp4`);
    if (!fs.existsSync(src)) { log(p.id, '下载失败，跳过'); continue; }
    try {
      const total = duration(src);
      const frames = [0.2, 0.5, 0.8].map((k, i) => { const f = path.join(WORK, `f-${p.id}-${i}.jpg`); ff('-ss', String(total * k), '-i', src, '-frames:v', '1', '-vf', 'scale=360:-1', '-q:v', '4', f); return `data:image/jpeg;base64,${fs.readFileSync(f).toString('base64')}`; });
      let tag = null, visionOk = false;
      try { tag = await askVision(frames, TEMPLATE_PROMPT); visionOk = true; } catch (e) { log(p.id, '视觉模型不可用，改用规则标签：', e.message); }
      if (!visionOk) tag = heuristicTag(p, meta.get(p.id) || {});
      if (tag.persons !== 1 || !tag.imitable || tag.safe === false) { log(p.id, visionOk ? '视觉筛选未通过' : '规则筛选未通过（命中排除词）', JSON.stringify(tag)); continue; }
      const t = build(p, meta.get(p.id) || {}, tag, src, total);
      // 分段必须有供应商能访问的公网地址，否则模板上线了也生成不了。
      // 用应用服务器自托管地址（nginx 直接服务、支持 Range、永不过期），不再用 30 天签名的飞书 CDN
      for (const seg of t.segments) seg.remote = `${SEGMENT_BASE}/${seg.url}`;
      added.push(t);
      log(p.id, `入选「${t.title}」${t.duration}s ${t.gender}/${t.framing}/${t.motion} → ${t.segments.length} 段`);
    } catch (e) { log(p.id, '处理失败，跳过：', e.message); }
  }
  finish(existing, added);
}

// 视觉模型不可用（如账户余额不足）时的规则标签：从抖音文案关键词推断，宁可不入库也不乱标
function heuristicTag(p, m) {
  const desc = String((m && m.desc) || p.desc || '');
  const BLOCK = ['口播', '新闻', '影视', '剪辑', '带货', '广告', '直播回放', '采访', '综艺', '电视'];
  const blocked = BLOCK.some((k) => desc.includes(k));
  const category = /变装|换装|妆/.test(desc) ? '变装' : /舞|跳|摇|卡点|手势|比心|运镜|卡点/.test(desc) ? '舞蹈' : /剧情|故事|演技|反转/.test(desc) ? '剧情' : '生活';
  const motion = /手势|比心|坐|温柔|慢/.test(desc) ? 'low' : /跳|摇|大幅|全身|腾|翻|甩/.test(desc) ? 'high' : 'mid';
  return {
    title: desc.replace(/#\S+/g, '').trim().slice(0, 6) || '抖音热门',
    category, gender: 'unknown', framing: 'half_body', motion,
    target: '画面中唯一的主要人物',
    persons: 1, safe: true, imitable: !blocked,
  };
}

function build(p, m, tag, src, total) {
  const OUT = path.join(APP, 'public', 'assets', 'dy');
  fs.mkdirSync(path.join(OUT, 'seg'), { recursive: true });
  const VF = 'scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2,setsar=1';
  ff('-i', src, '-vf', VF, '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', path.join(OUT, `${p.id}.mp4`));
  ff('-ss', String(Math.min(1, total / 3)), '-i', src, '-frames:v', '1', '-vf', 'scale=540:960:force_original_aspect_ratio=decrease,pad=540:960:(ow-iw)/2:(oh-ih)/2', '-q:v', '3', path.join(OUT, `${p.id}.jpg`));
  const n = Math.max(1, Math.ceil(total / SEG_MAX)), len = total / n, segments = [];
  for (let i = 0; i < n; i++) {
    const start = +(i * len).toFixed(3), segDur = +(i === n - 1 ? total - start : len).toFixed(3);
    const file = path.join(OUT, 'seg', `${p.id}-${i + 1}.mp4`);
    ff('-ss', String(start), '-i', src, '-t', String(segDur), '-vf', VF, '-r', '24', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-movflags', '+faststart', file);
    segments.push({ index: i + 1, start, duration: +duration(file).toFixed(3), url: `assets/dy/seg/${p.id}-${i + 1}.mp4` });
  }
  return {
    id: `dy-${p.id}`, title: tag.title || (m.desc || '').replace(/#\S+/g, '').trim().slice(0, 8) || '抖音热门', category: ['舞蹈', '变装', '剧情', '生活'].includes(tag.category) ? tag.category : '舞蹈',
    likes: m.digg || m.likes || p.likes || 0, duration: Math.round(total), cover: `assets/dy/${p.id}.jpg`, video: `assets/dy/${p.id}.mp4`,
    author: `@${m.author || '抖音创作者'}`, platform: '抖音', sourceUrl: `https://www.douyin.com/video/${p.id}`,
    isDemo: false, isTest: false, available: true, multiple: false,
    targetDescription: tag.target || '画面中唯一的主要人物', originalCaption: (m.desc || '').replace(/#\S+/g, '').trim().slice(0, 40) || tag.title,
    gender: ['male', 'female'].includes(tag.gender) ? tag.gender : 'unknown', framing: tag.framing, motion: tag.motion,
    addedAt: Date.now(), status: 'online', segments,
  };
}

function finish(existing, added) {
  // 5. 过期下线（不删文件，只标 offline，随时可恢复；人工挑的老模板没有 addedAt，不会被下线）
  const cutoff = Date.now() - KEEP_DAYS * 86400000;
  let all = [...added, ...existing];
  let offlined = 0;
  all = all.map((t) => { if (t.addedAt && t.addedAt < cutoff && t.status !== 'offline') { offlined++; return { ...t, status: 'offline' }; } return t; });
  const online = all.filter((t) => t.status !== 'offline');
  if (online.length > MAX_TOTAL) { // 超上限：下线最老的自动入库项
    // 超上限：只淘汰「入库超过 3 天」且「点赞最低」的自动入库项，刚入库的不动
    const auto = online.filter((t) => t.addedAt && Date.now() - t.addedAt > 3 * 86400000).sort((a, b) => (a.likes || 0) - (b.likes || 0));
    for (const t of auto.slice(0, online.length - MAX_TOTAL)) { t.status = 'offline'; offlined++; }
  }
  log(`新增 ${added.length} 条，下线 ${offlined} 条，当前在线 ${all.filter((t) => t.status !== 'offline').length} 条`);
  if (DRY) { log('--dry：不写入模板文件'); return; }
  // 6. 备份 + 原子替换
  fs.mkdirSync(path.join(DATA, 'backup'), { recursive: true });
  if (fs.existsSync(TEMPLATES_FILE)) fs.copyFileSync(TEMPLATES_FILE, path.join(DATA, 'backup', `templates-${today}.json`));
  fs.writeFileSync(TEMPLATES_FILE + '.tmp', JSON.stringify(all, null, 1));
  fs.renameSync(TEMPLATES_FILE + '.tmp', TEMPLATES_FILE);
  return notify(`新增 ${added.length} 条：${added.map((t) => t.title).join('、') || '无'}；下线 ${offlined} 条`);
}

main().catch(async (e) => { log('异常退出：', e.stack || e.message); await notify('异常：' + e.message); process.exit(1); });
