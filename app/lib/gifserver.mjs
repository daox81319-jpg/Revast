import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

const FFMPEG = process.env.FFMPEG_BIN || '/opt/ffmpeg/ffmpeg';
const FFPROBE = process.env.FFPROBE_BIN || '/opt/ffmpeg/ffprobe';
const FONT_DIR = process.env.GIF_FONT_DIR || '/opt/recast/fonts';
const FONT_NAME = process.env.GIF_FONT_NAME || 'Noto Sans SC';
const CACHE_DIR = process.env.GIF_CACHE_DIR || path.join(os.tmpdir(), 'recast-gif-cache');
const GIFSICLE = process.env.GIFSICLE_BIN || '/usr/local/bin/gifsicle';
const MAX_CACHE = 60;
const BUDGET = Number(process.env.GIF_BUDGET || 640 * 1024); // 体积预算：超了就降档重编
// 由清晰到省流量的档位，命中预算就停
// 只跑一档：档位越多越慢，体积交给 gifsicle 收
const LADDER = [
  { fps: 6, colors: 128, dither: 'bayer', bayer: 3 },
];

let busy = null; // 单并发队列：2 核机器上同时跑多个 ffmpeg 会互相拖慢

function queue(task) {
  const next = busy ? busy.then(task, task) : task();
  busy = next.then(() => {}, () => {});
  return next;
}

export function ffmpegReady() {
  return fs.existsSync(FFMPEG) && fs.existsSync(FONT_DIR);
}

async function probeDims(file) {
  const { stdout } = await run(FFPROBE, [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height:format=duration',
    '-of', 'json', file,
  ], { timeout: 15000 });
  const info = JSON.parse(stdout || '{}');
  const s = (info.streams && info.streams[0]) || {};
  return { w: Number(s.width) || 0, h: Number(s.height) || 0, duration: Number(info.format && info.format.duration) || 0 };
}

function assColor() {
  return { main: '&H00FFFFFF', outline: '&H00141010', shadow: '&H66000000' };
}

function escapeAss(text) {
  return String(text).replace(/[\\{}]/g, (m) => (m === '\\' ? '\\\\' : '\\' + m));
}

function timeTag(ms) {
  return Math.max(0, Math.round(ms));
}

function animPrefix(mode, text, totalMs) {
  // 返回 { tags: 整行前置标签, body: 逐字内容 }
  const chars = [...text];
  if (mode === 'type') {
    const step = Math.max(90, Math.floor(totalMs / (chars.length + 2)));
    const body = chars.map((c, i) => {
      const t = timeTag(i * step);
      return `{\\alpha&HFF&\\t(${t},${t},\\alpha&H00&)}${escapeAss(c)}`;
    }).join('');
    return { tags: '', body };
  }
  if (mode === 'pop') {
    return {
      tags: '\\fscx52\\fscy52\\1a&HFF&\\t(0,110,\\fscx100\\fscy100\\1a&H00&)',
      body: escapeAss(text),
    };
  }
  if (mode === 'shake') {
    return {
      tags: '\\frz2\\t(0,70,\\frz-3)\\t(70,150,\\frz3)\\t(150,230,\\frz-2)\\t(230,320,\\frz1)',
      body: escapeAss(text),
    };
  }
  return { tags: '\\1a&HFF&\\t(0,140,\\1a&H00&)', body: escapeAss(text) };
}

function buildAss({ width, height, text, pos, mode, duration }) {
  const totalMs = Math.round(duration * 1000);
  const align = pos === 'top' ? 8 : pos === 'middle' ? 5 : 2;
  const fontSize = Math.max(30, Math.round(height * (pos === 'top' ? 0.058 : 0.082)));
  const marginV = Math.round(height * (pos === 'top' ? 0.06 : 0.07));
  const c = assColor();
  const anim = animPrefix(mode, text, totalMs);
  const styleTags = [
    `\\an${align}`,
    `\\pos(${Math.round(width / 2)},${align === 8 ? marginV : align === 5 ? Math.round(height / 2) : height - marginV})`,
    anim.tags,
  ].filter(Boolean).join('');
  const line = `Dialogue: 0,0:00:00.00,${new Date(totalMs + 400).toISOString().substr(11, 11)},Meme,,0,0,0,,{${styleTags}}${anim.body}`;
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Meme,${FONT_NAME},${fontSize},${c.main},${c.main},${c.outline},${c.shadow},-1,0,0,0,100,100,0,0,1,${Math.max(3, Math.round(fontSize * 0.1))},${Math.max(1, Math.round(fontSize * 0.045))},${align},40,40,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${line}
`;
}

function toneFilter(tone) {
  if (tone === 'mono') return 'hue=s=0,';
  if (tone === 'vintage') return 'eq=saturation=0.55:contrast=1.06:gamma=1.04,colorbalance=rs=0.08:bs=-0.06,';
  return '';
}

function cacheKey(payload) {
  return crypto.createHash('sha1').update(JSON.stringify(payload)).digest('hex').slice(0, 20);
}

function hasGifsicle() {
  try { return fs.existsSync(GIFSICLE); } catch { return false; }
}

// gifsicle 的 lossy 只动色块不动结构，配合 -O3 能把体积砍掉一半左右
async function shrink(file, budget, dir) {
  if (!hasGifsicle()) return file;
  const attempts = [150, 200];
  let best = file;
  for (const lossy of attempts) {
    const out = path.join(dir, `lossy-${lossy}.gif`);
    try {
      await run(GIFSICLE, ['-O3', `--lossy=${lossy}`, file, '-o', out], { timeout: 30000 });
    } catch { continue; }
    if (!fs.existsSync(out)) continue;
    best = out;
    if (fs.statSync(out).size <= budget) return out;
  }
  return best;
}

function pruneCache() {
  try {
    const files = fs.readdirSync(CACHE_DIR).map((f) => {
      const p = path.join(CACHE_DIR, f);
      return { p, t: fs.statSync(p).mtimeMs };
    }).sort((a, b) => b.t - a.t);
    for (const f of files.slice(MAX_CACHE)) fs.unlinkSync(f.p);
  } catch { /* 缓存目录不存在时忽略 */ }
}

export async function renderGif(opts) {
  const {
    file, start = 0, duration = 2.1, text = '', pos = 'bottom',
    mode = 'type', tone = 'original', width = 480, fps = 14,
  } = opts;

  if (!ffmpegReady()) throw Object.assign(new Error('服务端转码未就绪'), { code: 503, text: '服务端转码没装好。' });
  if (!fs.existsSync(file)) throw Object.assign(new Error('片段不存在'), { code: 404, text: '这个片段文件找不到。' });

  const cleanText = String(text || '').replace(/\s+/g, '').slice(0, 18);

  const payload = { file: path.basename(file), start: Number(start.toFixed(2)), duration: Number(duration.toFixed(2)), text: cleanText, pos, mode, tone, width };
  const key = cacheKey(payload);
  const cached = path.join(CACHE_DIR, `${key}.gif`);
  if (fs.existsSync(cached)) return { buffer: fs.readFileSync(cached), key, cached: true };

  return queue(async () => {
    if (fs.existsSync(cached)) return { buffer: fs.readFileSync(cached), key, cached: true };
    const info = await probeDims(file);
    if (!info.w || !info.h) throw Object.assign(new Error('PROBE_FAILED'), { code: 400, text: '这个片段读不出画面。' });
    const outW = Math.min(720, Math.max(240, Math.round(width / 2) * 2));
    const outH = Math.round((outW * info.h) / info.w / 2) * 2;
    const maxStart = Math.max(0, (info.duration || 0) - duration - 0.1);
    const ss = Math.min(Math.max(0, Number(start) || 0), maxStart);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recast-gif-'));
    const assFile = path.join(dir, 'sub.ass');
    if (cleanText) fs.writeFileSync(assFile, buildAss({ width: outW, height: outH, text: cleanText, pos, mode, duration }));
    const outFile = path.join(dir, 'out.gif');
    try {
    for (let i = 0; i < LADDER.length; i++) {
      const step = LADDER[i];
      fs.rmSync(outFile, { force: true });
      const pre = [
        `fps=${step.fps}`,
        `scale=${outW}:${outH}:flags=lanczos`,
        toneFilter(tone).replace(/,$/, ''),
        cleanText ? `subtitles=sub.ass:fontsdir=${FONT_DIR}` : '',
      ].filter(Boolean).join(',');
      const ditherArg = step.dither === 'bayer' ? `dither=bayer:bayer_scale=${step.bayer}` : `dither=${step.dither}`;
      try {
        await run(FFMPEG, [
          '-y', '-v', 'error',
          '-ss', String(ss), '-t', String(duration),
          '-i', file,
          '-filter_complex', `[0:v]${pre},split[a][b];[a]palettegen=max_colors=${step.colors}:stats_mode=diff[p];[b][p]paletteuse=${ditherArg}:diff_mode=rectangle`,
          '-loop', '0', '-gifflags', '+transdiff', '-fps_mode', 'passthrough', outFile,
        ], { cwd: dir, timeout: 45000, maxBuffer: 8 * 1024 * 1024 });
      } catch (e) {
        if (i === LADDER.length - 1) throw e;
        continue;
      }
      if (!fs.existsSync(outFile)) continue;
      const size = fs.statSync(outFile).size;
      if (size < 2000) continue;
      if (size <= BUDGET || i === LADDER.length - 1) {
        const finalFile = await shrink(outFile, BUDGET, dir);
        const buffer = fs.readFileSync(finalFile);
        fs.mkdirSync(CACHE_DIR, { recursive: true });
        fs.writeFileSync(cached, buffer);
        pruneCache();
        return { buffer, key, cached: false, width: outW, height: outH, quality: step };
      }
    }
    throw Object.assign(new Error('ENCODE_FAILED'), { code: 500, text: '转码没产出文件。' });
  } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

export function resolveLocalVideo(rootDir, src) {
  const raw = String(src || '').trim();
  if (!raw || /^https?:/i.test(raw) || raw.startsWith('//')) return null;
  const rel = raw.replace(/^\/+/, '');
  const full = path.join(rootDir, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!full.startsWith(rootDir)) return null;
  if (!/\.(mp4|webm|mov|m4v)$/i.test(full)) return null;
  return fs.existsSync(full) ? full : null;
}

// 浏览器解不了的图片（TIFF、老式 JPEG 变体、异常 HEIC 等）兜底：
// 交给服务器上的 ffmpeg 转成标准 JPEG，前端只认 JPEG。
export async function convertImageToJpeg(buf, { max = 1600 } = {}) {
  if (!ffmpegReady()) throw Object.assign(new Error('服务端转码未就绪'), { code: 503, text: '服务端转码没装好。' });
  if (!buf || buf.length < 16) throw Object.assign(new Error('图片内容为空'), { code: 400, text: '图片内容为空。' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recast-img-'));
  const src = path.join(dir, 'in.bin');
  const out = path.join(dir, 'out.jpg');
  fs.writeFileSync(src, buf);
  try {
    await queue(() => run(FFMPEG, [
      '-v', 'error', '-y', '-i', src,
      '-vf', `scale='min(${max},iw)':'min(${max},ih)':force_original_aspect_ratio=decrease`,
      '-frames:v', '1', '-q:v', '3', '-pix_fmt', 'yuvj420p', out,
    ], { timeout: 30000, maxBuffer: 8 * 1024 * 1024 }));
    const jpg = fs.readFileSync(out);
    if (!jpg.length) throw Object.assign(new Error('转码结果为空'), { code: 422, text: '这张图片转换失败。', tagged: true });
    return jpg;
  } catch (e) {
    // 不把 ffmpeg 的命令行回给前端
    if (e && e.tagged) throw e;
    throw Object.assign(new Error('图片无法转换'), { code: 422, text: '这张图片转换失败，换一张试试。', tagged: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
