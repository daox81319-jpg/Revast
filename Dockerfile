# ===== RECAST 镜像：Node 业务层 + Python 数据服务（单镜像双进程）=====
# tini 做 PID 1（信号转发 + 僵尸回收），start.sh 调度 Node 与 uvicorn
#
# 构建：docker build --no-cache --build-arg REVAST_ENV=prod -t aiajpro-cn-beijing.cr.volces.com/aiajpro/opsapi:prod_1.0.10_amd64 .
# 运行：docker run -d -p 9833:9833 \
#        -e VIDEO_API_KEY=xxx -e CHAT_API_KEY=xxx \
#        -e PUBLIC_BASE=https://reaweb.37ae.com \
#        -v recast-data:/app/data \
#        aiajpro-cn-beijing.cr.volces.com/aiajpro/opsapi:prod_1.0.10_amd64
# 注意：Node 监听端口必须与平台声明的容器端口一致（reaweb:9833/TCP → PORT=9833），否则网关 502

FROM node:22-bookworm-slim

# 系统依赖：
#   ffmpeg   — 视频拼接 / ffprobe 探针 / GIF 字幕渲染
#   gifsicle — GIF 表情包压缩
#   python3 + python3-pip — 数据服务运行时
#   curl     — start.sh 健康检查
#   tini     — PID 1 信号转发与僵尸进程回收
# 先换国内镜像源（官方 deb.debian.org 在国内极慢，apt 下载 170+ 包需 30+ 分钟）
RUN sed -i 's|deb.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources 2>/dev/null \
    || sed -i 's|deb.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list 2>/dev/null || true \
    && apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg gifsicle python3 python3-pip curl tini \
    && rm -rf /var/lib/apt/lists/*

# Python 数据服务依赖（独立层：requirements.txt 不变时命中缓存）
WORKDIR /app/db_service
COPY app/db_service/requirements.txt ./
# -i 阿里云 PyPI 镜像加速（官方 pypi.org 在国内 ~40KB/s）
RUN pip3 install --no-cache-dir --break-system-packages \
    -i https://mirrors.aliyun.com/pypi/simple/ \
    -r requirements.txt

# 应用代码
WORKDIR /app
COPY app/ /app/

# 字体（GIF 字幕渲染，gifserver.mjs 读 GIF_FONT_DIR）
COPY fonts/ /opt/recast/fonts/

# 修复 Windows 构建的 CRLF 行尾 + 赋予执行权限
RUN sed -i 's/\r$//' /app/start.sh && chmod +x /app/start.sh

# 运行时默认配置（非敏感项；密钥经 docker run -e 注入）
#   PORT=9833        Node 监听端口（须与平台 Service/容器端口声明一致，如 reaweb:9833/TCP）
#   FFMPEG_BIN/FFPROBE_BIN/GIFSICLE_BIN  指向 apt 安装路径（gifserver.mjs 默认 /opt/ffmpeg 不存在）
#   DB_API           Node 调用数据服务的内部地址（同容器 127.0.0.1）
#   SERVICE_PORT     数据服务端口
ENV NODE_ENV=production \
    PORT=9833 \
    FFMPEG=ffmpeg \
    FFMPEG_BIN=/usr/bin/ffmpeg \
    FFPROBE_BIN=/usr/bin/ffprobe \
    GIFSICLE_BIN=/usr/bin/gifsicle \
    GIF_FONT_DIR=/opt/recast/fonts \
    DB_API=http://127.0.0.1:8790 \
    SERVICE_PORT=8790 \
    TEMPLATES_FILE=../public/demo-templates.json

# 构建参数：环境标识（prod/staging），代码可读 process.env.REVAST_ENV 做差异化
ARG REVAST_ENV=prod
ENV REVAST_ENV=${REVAST_ENV}

# 任务成片 / 分段下载落盘（运行态，挂卷持久化）
VOLUME ["/app/data"]

EXPOSE 9833

# tini 做 PID 1，start.sh 调度双进程
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["bash", "/app/start.sh"]
