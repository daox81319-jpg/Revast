#!/usr/bin/env node
/**
 * 把下载好的抖音原片加工成 RECAST 模板（离线一次性执行）
 *
 * 输入：
 *   PICKS  入选清单 JSON：[{id,title,category,target}]
 *   RAW    原片目录：<id>.mp4 + meta.json（douyin-fetch.mjs download 的产物）
 * 输出（写到 public/）：
 *   assets/dy/<id>.mp4         预览片：h264 720p，保留原声（也是成片 BGM 来源）
 *   assets/dy/<id>.jpg         封面
 *   assets/dy/seg/<id>-<n>.mp4 生成用分段：h264 720p 24fps 无声，每段 ≤ SEG_MAX 秒
 *   demo-templates.json        模板清单（含 segments）
 *
 * 为什么切段：Seedance 2.5 视频编辑单次跟随原片时长出片，实测 10s、20s 均可；
 * 长视频必须分段生成再拼接。SEG_MAX 默认 15s，可用环境变量调整。
 *
 * 用法：PICKS=../douyin/picks.json RAW=../douyin/raw FFMPEG=ffmpeg node tools/prepare-templates.mjs
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const SEG_MAX = Number(process.env.SEG_MAX || 15);
const ROOT = path.join(import.meta.dirname, '..', 'public');
const PICKS = JSON.parse(fs.readFileSync(process.env.PICKS, 'utf8'));
const RAW = process.env.RAW;
const META = new Map(JSON.parse(fs.readFileSync(path.join(RAW, 'meta.json'), 'utf8')).map((m) => [m.id, m]));
const OUT = path.join(ROOT, 'assets', 'dy');
fs.mkdirSync(path.join(OUT, 'seg'), { recursive: true });

const ff = (...args) => execFileSync(FFMPEG, ['-y', '-loglevel', 'error', ...args], { stdio: ['ignore', 'ignore', 'inherit'] });
function duration(file) {
  // ffmpeg -i 不给输出文件时退出码非 0，从 stderr 里读 Duration
  try { execFileSync(FFMPEG, ['-i', file], { stdio: 'pipe' }); } catch (e) {
    const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(String(e.stderr));
    if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }
  throw new Error('读不到时长: ' + file);
}
const VF = 'scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2,setsar=1';

const templates = [];
for (const p of PICKS) {
  const src = path.join(RAW, `${p.id}.mp4`);
  const meta = META.get(p.id) || {};
  const total = duration(src);
  ff('-i', src, '-vf', VF, '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', path.join(OUT, `${p.id}.mp4`));
  ff('-ss', String(Math.min(1, total / 3)), '-i', src, '-frames:v', '1', '-vf', 'scale=540:960:force_original_aspect_ratio=decrease,pad=540:960:(ow-iw)/2:(oh-ih)/2', '-q:v', '3', path.join(OUT, `${p.id}.jpg`));

  // 均分：避免最后一段过短（过短的参考视频容易被拒或动作断裂）
  const n = Math.max(1, Math.ceil(total / SEG_MAX));
  const len = total / n;
  const segments = [];
  for (let i = 0; i < n; i++) {
    const start = +(i * len).toFixed(3);
    const segDur = +(i === n - 1 ? total - start : len).toFixed(3);
    const file = path.join(OUT, 'seg', `${p.id}-${i + 1}.mp4`);
    ff('-ss', String(start), '-i', src, '-t', String(segDur), '-vf', VF, '-r', '24', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-movflags', '+faststart', file);
    segments.push({ index: i + 1, start, duration: +duration(file).toFixed(3), url: `assets/dy/seg/${p.id}-${i + 1}.mp4` });
  }
  templates.push({
    id: `dy-${p.id}`,
    title: p.title,
    category: p.category,
    likes: meta.digg || 0,
    duration: Math.round(total),
    cover: `assets/dy/${p.id}.jpg`,
    video: `assets/dy/${p.id}.mp4`,
    author: `@${meta.author || '抖音创作者'}`,
    platform: '抖音',
    sourceUrl: `https://www.douyin.com/video/${p.id}`,
    isDemo: false,
    isTest: false,
    available: true,
    multiple: false,
    targetDescription: p.target,
    originalCaption: (meta.desc || '').replace(/#\S+/g, '').trim().slice(0, 40) || p.title,
    segments,
  });
  console.log(`${p.id} ${total.toFixed(1)}s → ${n} 段 × ${len.toFixed(1)}s  ${p.title}`);
}
fs.writeFileSync(path.join(ROOT, 'demo-templates.json'), JSON.stringify(templates, null, 1));
console.log(`写入 ${templates.length} 个模板 → public/demo-templates.json`);
