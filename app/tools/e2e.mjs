#!/usr/bin/env node
/**
 * 端到端验收：模拟前端，走真实接口
 *   上传头像 → 提交真人替换 → 轮询（分段进度）→ 拼接 → 下载成片 → 校验时长
 *
 * 用法：node tools/e2e.mjs <照片路径> <模板id...>
 *   例：node tools/e2e.mjs public/assets/portrait-0.jpg dy-7693413395038506633 dy-7698640375438642466
 * 环境变量：BASE（默认 http://127.0.0.1:8787）、FFMPEG
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const BASE = (process.env.BASE || 'http://127.0.0.1:8787').replace(/\/$/, '');
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const [photo, ...ids] = process.argv.slice(2);
if (!photo || !ids.length) { console.log('用法: node tools/e2e.mjs <照片> <模板id...>'); process.exit(1); }
const ext = path.extname(photo).slice(1).replace('jpg', 'jpeg');
const dataUrl = `data:image/${ext};base64,${fs.readFileSync(photo).toString('base64')}`;
const templates = await fetch(`${BASE}/api/templates`).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dur = (f) => { try { execFileSync(FFMPEG, ['-i', f], { stdio: 'pipe' }); } catch (e) { const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(String(e.stderr)); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : NaN; } };
fs.mkdirSync('e2e-out', { recursive: true });

async function one(id) {
  const t = templates.find((x) => x.id === id);
  const t0 = Date.now();
  const log = (...a) => console.log(`[${t.title} ${t.duration}s ${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);
  const sub = await fetch(`${BASE}/api/tasks`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requestId: crypto.randomUUID(), templateId: id, photoDataUrl: dataUrl, scope: 'full' }) });
  const s = await sub.json();
  if (!sub.ok) { log('提交失败', s.error, JSON.stringify(s.detail || '')); return { id, ok: false, error: s.error }; }
  log('已提交', s.id, `分 ${s.segments} 段`);
  let last = '';
  for (let i = 0; i < 240; i++) {
    await sleep(15000);
    const q = await fetch(`${BASE}/api/tasks/${s.id}`, { headers: { authorization: `Bearer ${s.token}` } }).then((r) => r.json());
    const line = `${q.state} ${q.segmentsDone}/${q.segments}${q.merging ? ' 拼接中' : ''} [${q.vendorStatus}]`;
    if (line !== last) { log(line); last = line; }
    if (q.state === 'failed') return { id, ok: false, error: q.error };
    if (q.state === 'succeeded') {
      const r = await fetch(`${BASE}/${q.videoUrl}`);
      const file = path.join('e2e-out', `${process.env.OUT_TAG ? process.env.OUT_TAG + '-' : ''}${id}.mp4`);
      fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
      const d = dur(file);
      log('成片', file, `${d.toFixed(1)}s（原片 ${t.duration}s）`, fs.statSync(file).size, 'bytes');
      return { id, ok: true, file, duration: d, source: t.duration, seconds: (Date.now() - t0) / 1000 };
    }
  }
  return { id, ok: false, error: '超时' };
}

const results = await Promise.all(ids.map(one));
console.log(JSON.stringify(results, null, 1));
fs.writeFileSync(`e2e-out/${process.env.OUT_TAG ? process.env.OUT_TAG + '-' : ''}result.json`, JSON.stringify(results, null, 1));
