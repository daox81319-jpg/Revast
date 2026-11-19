// RECAST 数据服务客户端：Node 业务层通过它访问 MySQL（经由 Python FastAPI + SQLAlchemy 2.0 AsyncSession）。
// 取代原 tasks Map + data/tasks/*.json + data/video-assets.json 的文件持久化。
//
// 并发模型：
// - 任务状态全在 MySQL，多 Node 实例共享同一份真相（不再各自内存 Map）；
// - 拼接抢锁走 db.claimMerge（MySQL 条件原子 UPDATE），多实例同时只一个赢；
// - 视频资产登记走 db.getOrRegisterVideoAsset（唯一键幂等），并发登记同一段只存一条。

const BASE = (process.env.DB_API || 'http://127.0.0.1:8790').replace(/\/$/, '');
const TOKEN = process.env.DB_TOKEN || '';
const TIMEOUT = 8000;

class DbError extends Error {
  constructor(status, code, text) { super(`db ${status}: ${text}`); this.status = status; this.code = code; this.text = text; }
}

async function call(method, path, body, timeout = TIMEOUT) {
  const ac = new AbortController();
  const to = setTimeout(() => ac.abort(), timeout);
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(TOKEN ? { 'x-internal-token': TOKEN } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ac.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      let code = 'DB_ERROR'; let msg = text;
      try { const j = JSON.parse(text); msg = j.detail || j.error || text; code = j.code || code; } catch { /* 非JSON错误体 */ }
      throw new DbError(res.status, code, msg);
    }
    return text ? JSON.parse(text) : null;
  } finally {
    clearTimeout(to);
  }
}

// 二进制上传（成片/大文件走这里，不 JSON 化）
async function uploadRaw(path, buf, contentType, timeout = 300000) {
  const ac = new AbortController();
  const to = setTimeout(() => ac.abort(), timeout);
  try {
    const res = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'content-type': contentType, ...(TOKEN ? { 'x-internal-token': TOKEN } : {}) },
      body: buf,
      signal: ac.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = text; try { msg = JSON.parse(text).detail || text; } catch { /* 非JSON错误体 */ }
      throw new DbError(res.status, 'DB_ERROR', msg);
    }
    return JSON.parse(text);
  } finally {
    clearTimeout(to);
  }
}

// ---- 形状转换：API 用 camelCase + providerTaskId/startSec/durationSec，Node 用 providerId/start/duration ----
function segFromApi(s) {
  return {
    index: s.index, providerId: s.providerTaskId, status: s.status,
    videoUrl: s.videoUrl || '', usage: s.usage, error: s.error || '', errorCode: s.errorCode || '',
    start: s.startSec ?? 0, duration: s.durationSec ?? 0,
  };
}
function taskFromApi(t) {
  return {
    id: t.id, token: t.token, createdAt: t.createdAt, templateId: t.templateId,
    assetId: t.assetId, engine: t.engine, scope: t.scope, resolution: t.resolution,
    photoUrl: t.photoUrl, state: t.state, finalFile: t.finalFile || '',
    mergedAt: t.mergedAt, mergeError: t.mergeError || '',
    segments: (t.segments || []).map(segFromApi),
  };
}
function segToPatch(s) {
  const p = { index: s.index };
  if (s.status !== undefined) p.status = s.status;
  if (s.videoUrl !== undefined) p.videoUrl = s.videoUrl;
  if (s.usage !== undefined) p.usage = s.usage;
  if (s.error !== undefined) p.error = s.error;
  if (s.errorCode !== undefined) p.errorCode = s.errorCode;
  return p;
}

export const db = {
  healthy: async () => { try { await call('GET', '/healthz'); return true; } catch { return false; } },

  createTask: async (t) => {
    const res = await call('POST', '/internal/tasks', {
      id: t.id, token: t.token, templateId: t.templateId, engine: t.engine || '',
      scope: t.scope || 'full', resolution: t.resolution || '', assetId: t.assetId || '',
      photoUrl: t.photoUrl || '',
      segments: (t.segments || []).map((s) => ({
        index: s.index, providerTaskId: s.providerId, startSec: s.start || 0,
        durationSec: s.duration || 0, status: s.status || 'QUEUED',
      })),
    });
    return taskFromApi(res);
  },

  getTask: async (id) => {
    try { return taskFromApi(await call('GET', `/internal/tasks/${encodeURIComponent(id)}`)); }
    catch (e) { if (e.status === 404) return null; throw e; }
  },

  patchTask: async (id, patch) => taskFromApi(await call('PATCH', `/internal/tasks/${encodeURIComponent(id)}`, patch)),

  updateSegments: async (id, segs) => {
    await call('PUT', `/internal/tasks/${encodeURIComponent(id)}/segments`, { segments: segs.map(segToPatch) });
  },

  claimMerge: async (id) => (await call('POST', `/internal/tasks/${encodeURIComponent(id)}/merge/claim`)).claimed,
  finishMerge: async (id, finalFile) => call('POST', `/internal/tasks/${encodeURIComponent(id)}/merge/finish`, { finalFile }),
  failMerge: async (id, error) => call('POST', `/internal/tasks/${encodeURIComponent(id)}/merge/fail`, { error }),

  listActiveTasks: async (maxAgeSec = 7200) => {
    const res = await call('GET', `/internal/tasks/active?max_age_sec=${maxAgeSec}&limit=200`);
    return (res || []).map(taskFromApi);
  },

  getVideoAsset: async (srcUrl) => {
    try { return (await call('GET', `/internal/video-assets?srcUrl=${encodeURIComponent(srcUrl)}`)).assetUri; }
    catch (e) { if (e.status === 404) return null; throw e; }
  },
  // 已登记返回库内值；否则写入给定 assetUri + 原始 assetId（并发下唯一键挡住重复，后到者读先到者）
  registerVideoAsset: async (srcUrl, assetUri, assetId = '') =>
    (await call('POST', '/internal/video-assets', { srcUrl, assetUri, assetId, assetType: 'Video' })).assetUri,

  syncTemplates: async () => (await call('POST', '/internal/templates/sync')).synced,

  // 用户照片 → 自家 TOS 公网 URL（素材登记用）；大图上传放宽到 120s
  tosPhotoUrl: async (dataUrl) =>
    call('POST', '/internal/photo-url', { dataUrl }, 120000),

  // 成片等二进制 → TOS 公网 URL（key 为完整对象键，如 recastvideo/gen/<id>.mp4）
  tosUpload: async (buf, key, contentType = 'video/mp4') =>
    (await uploadRaw(`/internal/tos-upload?key=${encodeURIComponent(key)}`, buf, contentType)).url,
};

export { DbError };
