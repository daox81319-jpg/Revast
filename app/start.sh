#!/bin/bash
# RECAST 容器启动：tini(PID 1) → 本脚本调度 Node + Python 数据服务双进程
set -m

# 优雅关停：docker stop 发 SIGTERM 时，杀掉两个子进程
cleanup() {
  echo "[start] shutting down services..."
  kill "$DB_PID" "$NODE_PID" 2>/dev/null
  wait "$DB_PID" "$NODE_PID" 2>/dev/null
  exit 0
}
trap cleanup TERM INT

# 1) Python 数据服务（FastAPI + SQLAlchemy 2.0 + MySQL，仅 127.0.0.1 内部调用）
cd /app/db_service
python3 -m uvicorn main:app --host 127.0.0.1 --port "${SERVICE_PORT:-8790}" &
DB_PID=$!

# 2) 等数据服务健康（首次启动建表 + 同步 200 模板，约 5~10s）
echo "[start] waiting for data service on :${SERVICE_PORT:-8790}..."
ok=0
for i in $(seq 1 60); do
  if curl -sf "http://127.0.0.1:${SERVICE_PORT:-8790}/healthz" >/dev/null 2>&1; then
    echo "[start] data service ready (${i}s)"
    ok=1; break
  fi
  sleep 1
done
[ "$ok" = "0" ] && echo "[start] WARNING: data service not healthy after 60s, starting Node anyway"

# 3) Node 业务层（对外 HTTP，监听 PORT=0.0.0.0）
cd /app
node server.mjs &
NODE_PID=$!

# 4) 任一进程退出即关停全部（容器重启策略接管）
wait -n
echo "[start] a service exited, shutting down"
cleanup
