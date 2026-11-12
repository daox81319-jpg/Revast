// 把本地分段发布成供应商可拉取的公网地址。
// 默认用飞书妙搭应用存储（lark-cli，30 天签名链接）；STORAGE=none 时返回 null，由 server 回退到 PUBLIC_BASE。
// 研发部署时在这里换成 OSS / TOS / S3 的永久地址即可，只需改这一个函数。
import { execFileSync } from 'node:child_process';

const APP_ID = process.env.MIAODA_APP_ID || 'app_17ggnrxbeuh';
const LARK = process.env.LARK_CLI || 'lark-cli';

export function publishSegment(file) {
  if (process.env.STORAGE === 'none') return null;
  const run = (args) => JSON.parse(execFileSync(LARK, args, { encoding: 'utf8', timeout: 180000 }));
  const up = run(['apps', '+file-upload', '--app-id', APP_ID, '--file', file, '--as', 'user']);
  const remotePath = up?.data?.path;
  if (!remotePath) throw new Error('分段上传失败');
  const sign = run(['apps', '+file-sign', '--app-id', APP_ID, '--path', remotePath, '--expires-in', '2592000', '--as', 'user']);
  const url = sign?.data?.url || sign?.data?.signed_url || sign?.data?.download_url;
  if (!url) throw new Error('分段签名失败');
  return url;
}
