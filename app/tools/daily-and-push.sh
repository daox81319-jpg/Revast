#!/bin/bash
# 每晚 0 点：本机采集 → 成功后推送到线上
# 服务器 CentOS 7 跑不了 Chrome，所以采集在这台 Mac 上做，产物 rsync 上去。
APP="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APP" || exit 1

NODE="$APP/../runtime/node/bin/node"
[ -x "$NODE" ] || NODE="$(command -v node)"
if [ ! -x "$NODE" ]; then
  echo "找不到 node，采集中止"
  exit 1
fi

"$NODE" tools/daily.mjs
rc=$?
# daily.mjs: 0=有新增 / 2=今天没找到（保留旧数据）/ 其他=异常
if [ $rc -eq 0 ] || [ $rc -eq 2 ]; then
  ./tools/push-remote.sh || echo "推送失败，下次采集会补上"
else
  echo "采集异常（退出码 $rc），跳过推送"
  exit $rc
fi
