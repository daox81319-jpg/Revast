#!/bin/bash
# 把本地采集结果（模板清单 + 封面 + 原片 + 分段）同步到线上服务器。
# 服务器 CentOS 7 的 glibc 2.17 跑不了新版 Chrome，所以采集在本机做，产物推上去。
# 服务器按 mtime 热加载 demo-templates.json，不需要重启。
set -euo pipefail
APP="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${RECAST_HOST:-root@115.190.137.98}"
KEY="${RECAST_KEY:-$HOME/.ssh/id_ed25519}"
DST="${RECAST_DST:-/opt/recast/app}"

echo "[$(date '+%F %T')] 同步模板清单与素材到 $HOST:$DST"
rsync -az --partial -e "ssh -i $KEY -o StrictHostKeyChecking=no -o ConnectTimeout=20" \
  --include 'demo-templates.json' --exclude '*' \
  "$APP/public/" "$HOST:$DST/public/"

rsync -az --partial -e "ssh -i $KEY -o StrictHostKeyChecking=no -o ConnectTimeout=20" \
  "$APP/public/assets/dy/" "$HOST:$DST/public/assets/dy/"

echo "[$(date '+%F %T')] 同步完成"
NODE_BIN="$APP/../runtime/node/bin/node"
[ -x "$NODE_BIN" ] || NODE_BIN="$(command -v node)"
# 注意：8787 只监听明文 HTTP（HTTPS 在 443/8443），这里必须用 http；校验失败不影响推送结果
n=$(curl -s -m 15 "http://115.190.137.98:8787/api/templates" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).length)}catch(e){console.log("解析失败")}})' || echo "校验跳过")
echo "线上模板数：$n"
