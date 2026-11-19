# ===== RECAST 镜像：Node 业务层 + Python 数据服务（单镜像双进程）=====
# tini 做 PID 1（信号转发 + 僵尸回收），start.sh 调度 Node 与 uvicorn
#
# 构建：docker build --no-cache --build-arg RECAST_ENV=prod -t aiajpro-cn-beijing.cr.volces.com/aiajpro/reaweb:prod_1.0.8_amd64 .
# 运行：docker run -d -p 8013:8013 \
#        -e VIDEO_API_KEY=xxx -e CHAT_API_KEY=xxx \
#        -e PUBLIC_BASE=https://reaweb.37ae.com \
#        -v recast-data:/app/data \
#        aiajpro-cn-beijing.cr.volces.com/aiajpro/reaweb:prod_1.0.8_amd64
# 注意：Node 监听端口必须与平台声明的容器端口一致（reaweb:8013/TCP → PORT=8013），否则网关 502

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
#   PORT=8013        Node 监听端口（须与平台 Service/容器端口声明一致，如 reaweb:8013/TCP）
#   FFMPEG_BIN/FFPROBE_BIN/GIFSICLE_BIN  指向 apt 安装路径（gifserver.mjs 默认 /opt/ffmpeg 不存在）
#   DB_API           Node 调用数据服务的内部地址（同容器 127.0.0.1）
#   SERVICE_PORT     数据服务端口
ENV NODE_ENV=production \
    PORT=8013 \
    FFMPEG=ffmpeg \
    FFMPEG_BIN=/usr/bin/ffmpeg \
    FFPROBE_BIN=/usr/bin/ffprobe \
    GIFSICLE_BIN=/usr/bin/gifsicle \
    GIF_FONT_DIR=/opt/recast/fonts \
    DB_API=http://127.0.0.1:8790 \
    SERVICE_PORT=8790 \
    TEMPLATES_FILE=../public/demo-templates.json

# 生产业务配置（app/.env 同步；平台托管部署无 -e 注入手段，烤入镜像开箱即用。
# .dockerignore 已排除 .env 文件本身，此处显式声明各键。轮换密钥时改这里重建。）
#   视频：37ae 网关，seedance 引擎；对话：OpenAI 兼容 /api/v1；存储：火山 TOS（预留）
ENV VIDEO_API_KEY=sk-c732ada2c2aee178e4958e94003a3a93d8793bf1f2c77f07 \
    VIDEO_API_BASE=https://api.37ae.com \
    VIDEO_MODEL=doubao-seedance-2-5-260628 \
    VIDEO_MODEL_FALLBACKS=doubao-seedance-2-5-260628,doubao-seedance-2-0-mini-260615,doubao-seedance-2-0-fast-260128,doubao-seedance-2-0-260128 \
    VIDEO_MATERIAL_KEY=SCK_Y \
    VIDEO_ENGINE=wan3 \
    WAN_MODEL=wan3.0-video \
    WAN_RESOLUTION=480P \
    CHAT_API_KEY=sk-c732ada2c2aee178e4958e94003a3a93d8793bf1f2c77f07 \
    CHAT_API_BASE=https://api.37ae.com/api/v1 \
    CHAT_MODEL=deepseek-v4-1-flash \
    PUBLIC_BASE=https://reaweb.37ae.com \
    TOS_BUCKET_NAME=aiajplatform-test-tos \
    TOS_ACCESS_KEY=AKLTMjAyMDJkODc1YjM1NDcyZmFkNTVjODY1MDgyZjgwZWI \
    TOS_SECRET_KEY=WlRSbE9EZGtOVEF4WmpFeU5HTTNZMkk0TnpSbVlqazRPVFZqT1RrMU9XTQ== \
    TOS_ENDPOINT=tos-cn-beijing.volces.com \
    TOS_REGION=cn-beijing \
    TOS_BASE_URL=https://tostest.aiaj.cc/ \
    TOS_PROCESS_RESIZE=?x-tos-process=image/resize,w_600 \
    TOS_PIC_KEY=recastpic \
    TOS_VIDEO_KEY=recastvideo

# 构建参数：环境标识（prod/staging），代码可读 process.env.RECAST_ENV 做差异化
ARG RECAST_ENV=prod
ENV RECAST_ENV=${RECAST_ENV}

# 任务成片 / 分段下载落盘（运行态，挂卷持久化）
VOLUME ["/app/data"]

EXPOSE 8013

# tini 做 PID 1，start.sh 调度双进程
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["bash", "/app/start.sh"]
