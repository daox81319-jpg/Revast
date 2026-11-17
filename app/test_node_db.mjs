// 端到端联调：通过 db.mjs 客户端验证 Node↔Python↔MySQL 全链路（不依赖视频供应商密钥）。
import fs from 'node:fs';
import path from 'node:path';
import { db } from './lib/db.mjs';

const TASK_DIR = path.resolve(process.env.DATA_DIR || path.join(import.meta.dirname, 'data'), 'tasks');
const id = 'integtest';
const token = 'tok-integ-2026';

// 1. 建任务：单段直接置 SUCCESS（跳过供应商轮询），便于测试拼接完成态
const created = await db.createTask({
  id, token, templateId: 'dy-integ', engine: 'wan3', scope: 'full', resolution: '480p',
  assetId: '', photoUrl: '',
  segments: [{ index: 1, providerId: '900000000000000099', start: 0, duration: 4, status: 'SUCCESS' }],
});
console.log('[1] createTask ->', created.state, 'segs=', created.segments.length, 'providerId=', created.segments[0].providerId);

// 2. 造一个成片文件，标记拼接完成
fs.mkdirSync(path.join(TASK_DIR, id), { recursive: true });
const finalFile = path.join(TASK_DIR, id, 'final.mp4');
fs.writeFileSync(finalFile, Buffer.from('dummy mp4'));
await db.finishMerge(id, finalFile);
console.log('[2] finishMerge ->', finalFile);

// 3. 查询：应得 succeeded + finalFile
const got = await db.getTask(id);
console.log('[3] getTask ->', { state: got.state, finalFile: got.finalFile, segStatus: got.segments[0].status, tokenOk: got.token === token });
const ok = got.state === 'succeeded' && got.finalFile === finalFile && got.segments[0].status === 'SUCCESS' && got.token === token;
console.log(ok ? '\n[PASS] Node↔Python↔MySQL 全链路通过' : '\n[FAIL] 校验不通过');

// 4. 并发抢锁幂等性：对已完成任务抢锁应失败（state=succeeded 被守卫挡住）
const claimed = await db.claimMerge(id);
console.log('[4] claimMerge on succeeded (期望 false) ->', claimed, claimed === false ? 'PASS' : 'FAIL');

// 5. 视频资产登记幂等
const a1 = await db.registerVideoAsset('http://test/seg-integ.mp4', 'asset://INTEG');
const a2 = await db.registerVideoAsset('http://test/seg-integ.mp4', 'asset://SHOULD_NOT_WIN');
console.log('[5] video-asset 幂等 ->', a1, a2, a1 === a2 && a1 === 'asset://INTEG' ? 'PASS' : 'FAIL');
