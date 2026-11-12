#!/usr/bin/env node
/**
 * 抖音热门可模仿视频抓取 + 无水印原片下载
 *
 * 为什么不用 yt-dlp：yt-dlp 的 Douyin extractor 需要 fresh cookies（实测报
 * "Fresh cookies (not necessarily logged in) are needed"）。抖音 web 接口带
 * a_bogus 签名，自己逆向成本高且常变。这里用真实 Chrome 打开公开页面，
 * 由页面自己完成签名，我们只通过 CDP 读取接口响应，稳定、免登录、免逆向。
 *
 * 用法：
 *   node tools/douyin-fetch.mjs discover            # 热榜 → 可模仿话题 → 候选池 out/pool.json
 *   node tools/douyin-fetch.mjs download <id...>    # 下载指定视频无水印原片到 out/raw/
 *   node tools/douyin-fetch.mjs page <url>          # 嗅探任意抖音页面（话题/音乐/热点）补充候选池
 *
 * 依赖：Node 20+、本机 Google Chrome。环境变量 CHROME 可覆盖浏览器路径。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT = path.resolve(process.env.OUT || 'out');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const API = /aweme\/v1\/web\/(hot\/search|aweme\/detail|challenge\/aweme|music\/aweme|search\/item|general\/search)/;
// 可模仿类内容的关键词：舞蹈、手势舞、卡点、变装、挑战、仿妆等
const IMITABLE = ['舞', '卡点', '手势', '跳', '摇', '挑战', '变装', '仿', '二创', '运镜', '比心', '同款'];

fs.mkdirSync(path.join(OUT, 'raw'), { recursive: true });
const poolFile = path.join(OUT, 'pool.json');
const pool = fs.existsSync(poolFile) ? JSON.parse(fs.readFileSync(poolFile, 'utf8')) : {};
// 登录态保存在固定的 Chrome 配置目录里，每晚采集复用，不要删。首次或过期时运行：node tools/douyin-fetch.mjs login
const PROFILE = path.resolve(process.env.CHROME_PROFILE || path.join(import.meta.dirname, '..', 'data', 'chrome-profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sniff(url, waitMs = 10000) {
  const port = 9400 + Math.floor(Math.random() * 400);
  const chrome = spawn(CHROME, [...(process.env.HEADFUL ? [] : ['--headless=new']), '--disable-gpu', '--no-first-run', `--remote-debugging-port=${port}`,
    `--user-data-dir=${PROFILE}`, '--window-size=1400,900', 'about:blank'], { stdio: 'ignore' });
  try {
    let list;
    for (let i = 0; i < 20 && !list; i++) { await sleep(300); list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => null); }
    const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
    let id = 0; const pending = new Map(); const reqs = new Map(); const found = [];
    const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
    await new Promise((r) => ws.addEventListener('open', r));
    ws.addEventListener('message', async (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); return; }
      if (m.method === 'Network.responseReceived' && API.test(m.params.response.url)) reqs.set(m.params.requestId, m.params.response.url);
      if (m.method === 'Network.loadingFinished' && reqs.has(m.params.requestId)) {
        const u = reqs.get(m.params.requestId); reqs.delete(m.params.requestId);
        const b = await send('Network.getResponseBody', { requestId: m.params.requestId });
        try { found.push({ url: u, json: JSON.parse(b.body) }); } catch { /* 非 JSON 忽略 */ }
      }
    });
    await send('Network.enable', { maxResourceBufferSize: 50e6, maxTotalBufferSize: 200e6 });
    await send('Page.enable'); await send('Runtime.enable');
    await send('Network.setUserAgentOverride', { userAgent: UA });
    await send('Page.navigate', { url });
    await sleep(waitMs);
    for (let i = 0; i < 4; i++) { await send('Runtime.evaluate', { expression: 'window.scrollBy(0,2000)' }); await sleep(2500); }
    ws.close();
    return found;
  } finally { chrome.kill(); }
}

function absorb(found, source) {
  let n = 0;
  for (const { json } of found) {
    const items = json.aweme_detail ? [json.aweme_detail] : (json.aweme_list || []);
    for (const a of items) {
      if (!a?.video?.play_addr?.url_list?.length || a.images) continue;
      if (!pool[a.aweme_id]) n++;
      pool[a.aweme_id] = { ...a, _source: source };
    }
  }
  fs.writeFileSync(poolFile, JSON.stringify(pool));
  return n;
}

function summary(a) {
  const v = a.video;
  return { id: a.aweme_id, duration: Math.round((v.duration || 0) / 100) / 10, width: v.width, height: v.height,
    likes: a.statistics?.digg_count || 0, shares: a.statistics?.share_count || 0, desc: (a.desc || '').replace(/\s+/g, ' ').slice(0, 60),
    author: a.author?.nickname, music: a.music?.title, url: `https://www.douyin.com/video/${a.aweme_id}`, source: a._source };
}

async function discover() {
  // 1. 热榜：公开接口，不需要签名
  const hot = await fetch('https://www.douyin.com/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&detail_list=1',
    { headers: { 'user-agent': UA, referer: 'https://www.douyin.com/' } }).then((r) => r.json());
  const words = [...(hot.data?.word_list || []), ...(hot.data?.trending_list || [])];
  const imitable = words.filter((w) => IMITABLE.some((k) => w.word.includes(k)));
  console.log(`热榜 ${words.length} 条，可模仿类 ${imitable.length} 条：${imitable.map((w) => w.word).join(' / ')}`);
  fs.writeFileSync(path.join(OUT, 'hot.json'), JSON.stringify(hot, null, 1));
  // 2. 每个热点页 → 拿到代表视频、话题、BGM
  const tags = new Map();
  for (const w of imitable) {
    const found = await sniff(`https://www.douyin.com/hot/${w.sentence_id}`);
    console.log(`  热点「${w.word}」新增 ${absorb(found, 'hot:' + w.word)}`);
    for (const { json } of found) {
      const a = json.aweme_detail; if (!a) continue;
      for (const t of a.text_extra || []) if (t.hashtag_id && IMITABLE.some((k) => (t.hashtag_name || '').includes(k))) tags.set('hashtag/' + t.hashtag_id, t.hashtag_name);
      if (a.music?.id_str) tags.set('music/' + a.music.id_str, a.music.title);
    }
  }
  // 2.5 长期种子话题：热榜以新闻为主，当天没有舞蹈热点也要有候选。可用 SEED_HASHTAGS 覆盖（逗号分隔 id:名称）
  const seeds = (process.env.SEED_HASHTAGS || '1767587433450525:手势舞,1708344870475783:喵阿里嘎多手势舞,1592199964257283:一学就会系列,1693646559445000:阿里嘎多猫耳舞,1602176131276813:甜妹,1764522524904461:一追就上头,1550169395535874:舞蹈,1548060864760834:dance,1608217596115972:gameboy,1567170068222978:转场,1580309661089805:手势舞教程')
    .split(',').map((x) => x.split(':'));
  for (const [id, name] of seeds) tags.set('hashtag/' + id, name);
  // 3. 话题页 / 同款 BGM 页：同一支舞的大量模仿视频都聚在这里
  for (const [p, name] of tags) {
    const found = await sniff(`https://www.douyin.com/${p}`);
    console.log(`  ${p}「${name}」新增 ${absorb(found, p)}`);
  }
  const rows = Object.values(pool).map(summary).filter((r) => r.duration > 0 && (r.height || 0) > (r.width || 0)).sort((a, b) => b.likes - a.likes);
  fs.writeFileSync(path.join(OUT, 'candidates.json'), JSON.stringify(rows, null, 1));
  console.log(`候选池 ${rows.length} 条竖屏视频 → ${path.join(OUT, 'candidates.json')}`);
}

async function download(ids) {
  const meta = [];
  for (const id of ids) {
    const a = pool[id];
    if (!a) { console.log(id, '不在候选池，先跑 discover 或 page'); continue; }
    const v = a.video;
    // 无水印地址：bit_rate 里按码率从高到低，最后兜底 play_addr
    const urls = [...(v.bit_rate || []).sort((x, y) => (y.bit_rate || 0) - (x.bit_rate || 0)).flatMap((b) => b.play_addr?.url_list || []), ...(v.play_addr?.url_list || [])];
    let ok = false;
    for (const u of urls) {
      const r = await fetch(u, { headers: { 'user-agent': UA, referer: 'https://www.douyin.com/' } }).catch(() => null);
      if (!r?.ok) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < 100000) continue;
      fs.writeFileSync(path.join(OUT, 'raw', `${id}.mp4`), buf); ok = true;
      console.log(id, 'OK', buf.length, 'bytes'); break;
    }
    if (!ok) console.log(id, 'FAIL');
    meta.push({ ...summary(a), ok, cover: v.cover?.url_list?.[0] });
  }
  fs.writeFileSync(path.join(OUT, 'raw', 'meta.json'), JSON.stringify(meta, null, 1));
}

const [cmd, ...rest] = process.argv.slice(2);

// 登录：弹出真实 Chrome 窗口，用户扫码；检测到 sessionid 后自动退出。登录态落在 PROFILE 目录，之后采集复用。
async function login() {
  fs.mkdirSync(PROFILE, { recursive: true });
  const port = 9300 + Math.floor(Math.random() * 90);
  const chrome = spawn(CHROME, ['--no-first-run', `--remote-debugging-port=${port}`, `--user-data-dir=${PROFILE}`, '--window-size=1200,900', 'https://www.douyin.com/'], { stdio: 'ignore' });
  let list; for (let i = 0; i < 30 && !list; i++) { await sleep(500); list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => null); }
  const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0; const pending = new Map();
  ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); } });
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  console.log('已打开 Chrome，请在窗口里点右上角「登录」并扫码（最多等 10 分钟）…');
  for (let i = 0; i < 300; i++) {
    await sleep(2000);
    const r = await send('Network.getAllCookies').catch(() => null);
    const names = new Set((r?.cookies || []).filter((x) => x.domain.includes('douyin.com')).map((x) => x.name));
    // 必须同时出现 sessionid 和 login_time 才算真登录（访客也会有一堆 cookie）
    const c = names.has('sessionid') && names.has('login_time');
    if (i % 15 === 0) console.log(`  等待登录… 已有 ${names.size} 个 cookie，sessionid=${names.has('sessionid')}`);
    if (c) { console.log('登录成功，正在写入磁盘…');
      // 不能直接 kill：Chrome 的 cookie 是延迟落盘的，必须走 Browser.close 正常退出，否则登录态丢失
      await sleep(5000); await send('Browser.close').catch(() => {});
      await new Promise((r) => { chrome.once('exit', r); setTimeout(r, 15000); });
      console.log('已保存到', PROFILE); return; }
  }
  ws.close(); chrome.kill(); console.log('等待超时，未检测到登录'); process.exit(1);
}

if (cmd === 'login') await login();
else if (cmd === 'discover') await discover();
else if (cmd === 'download') await download(rest);
else if (cmd === 'page') { console.log('新增', absorb(await sniff(rest[0]), rest[0])); }
else console.log('用法: discover | download <id...> | page <url>');
