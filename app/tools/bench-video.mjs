#!/usr/bin/env node
// 视频模型「秒出」实测器
// 用法（在装了 .env 的机器上，通常是线上服务器 /opt/recast/app）：
//   node tools/bench-video.mjs                      # 用 .env 里当前的 model
//   node tools/bench-video.mjs --model h3-max       # 换模型名测
//   node tools/bench-video.mjs --probe              # 只探测模型是否存在，不提交任务
// 输出：submit 耗时、排队耗时、总出片耗时、文件大小。任何一次失败都会打在最后。
import fs from 'node:fs';
import path from 'node:path';

const ARGS = process.argv.slice(2);
const flag = (n) => ARGS.includes(n);
const val = (n, d) => { const i = ARGS.indexOf(n); return i >= 0 ? ARGS[i + 1] : d; };

function loadEnv() {
  const file = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

const ENV = { ...loadEnv(), ...process.env };
const BASE = (ENV.VIDEO_API_BASE || 'https://api.37ae.com').replace(/\/$/, '');
const KEY = ENV.VIDEO_API_KEY;
const MODEL = val('--model', ENV.WAN_MODEL || ENV.VIDEO_MODEL || 'wan3.0-video-HW');
const PHOTO = ENV.BENCH_PHOTO || `${ENV.PUBLIC_BASE || ''}/assets/sample-original.jpg`;
const VIDEO = ENV.BENCH_VIDEO || `${ENV.PUBLIC_BASE || ''}/assets/dy/7543913115004947770.mp4`;

if (!KEY) {
  console.error('缺 VIDEO_API_KEY（.env 或环境变量）');
  process.exit(1);
}

const t0 = () => Number(process.hrtime.bigint() / 1000000n);
const call = async (p, init = {}) => {
  const res = await fetch(`${BASE}${p}`, {
    ...init,
    headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', ...(init.headers || {}) },
    signal: AbortSignal.timeout(180000),
  });
  const text = await res.text();
  return { status: res.status, text };
};

// 只做模型存在性探测：故意给一份不完整 payload，网关会先校验模型名
async function probe(model) {
  const { status, text } = await call('/api/v1/tasks/submit', {
    method: 'POST',
    body: JSON.stringify({ model, taskType: 2, requestId: `probe-${Date.now()}`, params: { input: { prompt: 'probe', media: [] } } }),
  });
  if (/模型不存在/.test(text)) return { ok: false, why: '模型不存在' };
  if (status === 429 || /balance/i.test(text)) return { ok: false, why: '余额不足' };
  return { ok: true, why: text.slice(0, 120) };
}

async function main() {
  if (flag('--probe')) {
    const r = await probe(MODEL);
    console.log(`${MODEL}: ${r.ok ? '存在（可提交）' : r.why}  ${r.ok ? '' : '|' + r.why}`);
    process.exit(r.ok ? 0 : 2);
  }
  console.log(`模型 ${MODEL}`);
  console.log(`参考图 ${PHOTO}`);
  console.log(`参考视频 ${VIDEO}\n`);

  const submitAt = t0();
  const payload = {
    model: MODEL,
    taskType: 2,
    requestId: `bench-${Date.now()}`,
    params: {
      input: {
        prompt: '把参考图里的主角替换到参考视频里，保持动作和镜头',
        media: [
          { type: 'reference_image', url: PHOTO },
          { type: 'reference_video', url: VIDEO },
        ],
      },
      parameters: { resolution: '480P', ratio: 'adaptive', duration: -1, audio: false, prompt_extend: false },
    },
  };
  const sub = await call('/api/v1/tasks/submit', { method: 'POST', body: JSON.stringify(payload) });
  const submitMs = t0() - submitAt;
  const body = (() => { try { return JSON.parse(sub.text); } catch { return {}; } })();
  if (sub.status !== 200) {
    console.log(`提交失败 ${sub.status} ${submitMs}ms`);
    console.log(JSON.stringify(body).slice(0, 400));
    process.exit(1);
  }
  const taskId = /"taskId"\s*:\s*(\d+)/.exec(sub.text)?.[1];
  console.log(`提交成功 ${submitMs}ms  taskId=${taskId}`);

  let firstReady = 0;
  const pollStart = t0();
  for (let i = 0; i < 240; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const q = await call(`/api/v1/tasks/query/${taskId}`, { method: 'GET' });
    const qb = (() => { try { return JSON.parse(q.text); } catch { return {}; } })();
    const state = qb.data?.status ?? qb.data?.state ?? '';
    if (!firstReady && i === 0) console.log(`首次查询 ${t0() - pollStart}ms  state=${state || '?'}`);
    if (/success|succeed|done|完成/i.test(String(state))) {
      firstReady = t0() - submitAt;
      const url = qb.data?.videoUrl || qb.data?.url || qb.data?.result?.[0]?.url;
      console.log(`出片 ${(firstReady / 1000).toFixed(1)}s`);
      if (url) {
        const v = await fetch(url);
        const len = Number(v.headers.get('content-length') || 0);
        console.log(`文件 ${(len / 1024 / 1024).toFixed(2)}MB ${url.slice(0, 80)}`);
      }
      return;
    }
    if (/fail|error/i.test(String(state))) {
      console.log(`失败 ${(t0() - submitAt) / 1000}s state=${state}`);
      console.log(JSON.stringify(qb).slice(0, 300));
      return;
    }
  }
  console.log(`超时 ${(t0() - submitAt) / 1000}s 仍未见结果`);
}

main().catch((e) => { console.error('bench 出错:', e.message); process.exit(1); });
