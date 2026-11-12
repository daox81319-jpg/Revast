# RECAST 交付说明（2026-10-25）

上传一张照片，选一条抖音爆款视频，把视频里的主角换成你，长短视频都按原片时长出片，配原声，可下载。

## 〇、仓库说明（入库范围）

本仓库只包含源代码与配置，以下内容按 .gitignore 排除，请勿提交：

| 排除项 | 原因 | 怎么补 |
|---|---|---|
| .env | 含供应商密钥 | cp app/.env.example app/.env 后填写 |
| app/data/ | 任务状态、成片、用户照片、日志（隐私+体积） | 运行时自动生成，需持久化挂盘 |
| app/public/assets/dy/ | 抖音原片/封面/分段，版权归创作者，体积 300MB+ | node tools/douyin-fetch.mjs discover 重新采集，或换成自有素材 |

抖音媒体素材不在库内，首次本地运行后模板预览图会缺图，属预期现象；
生产环境的模板库由每日采集管线更新（见 tools/daily.mjs / tools/push-remote.sh）。

## 一、快速跑起来（本地 3 步）

```bash
# 1. 依赖：Node 20+、ffmpeg（拼接长视频需要）
node -v && ffmpeg -version | head -1

# 2. 配置：复制示例，填 VIDEO_API_KEY
cp .env.example .env

# 3. 启动
node server.mjs
# 打开 http://127.0.0.1:8787
```

零第三方 npm 依赖，`server.mjs` 只用 Node 内置模块。

## 二、目录

```
app/
├── server.mjs               后端：API 代理、素材登记、分段生成、拼接、下载（约 700 行）
├── .env.example             配置说明
├── public/                  前端（纯静态，无构建）
│   ├── studio.html          入口
│   ├── app.js / core.js     全部交互逻辑
│   ├── *.css                样式（含 mobile.css 手机端）
│   ├── demo-templates.json  模板清单（38 条抖音视频，含分段信息）
│   └── assets/dy/           抖音原片预览、封面、生成用分段
├── tools/
│   ├── douyin-fetch.mjs     抖音热榜抓取 + 无水印下载
│   ├── prepare-templates.mjs 原片 → 模板（转码、封面、切段）
│   └── e2e.mjs              端到端验收脚本
└── data/                    运行时生成：任务状态、成片（需持久化、需备份）
```

## 三、核心链路

```
用户照片 → 公网图床 → 素材库登记 → asset://照片
模板原片 → 按 ≤15s 均分切段 → 每段公网地址（→ 素材库登记 asset://视频）
每段一个 Seedance 2.5 任务（duration=-1 跟随段长）→ 并行生成
全部完成 → ffmpeg 按序拼接 + 铺回原片音轨 → 成片落盘 → 下载
```

### 长短视频的处理（关键参数）

| 参数 | 值 | 原因 |
|---|---|---|
| `duration` | `-1` | 视频编辑必须跟随参考视频，写死秒数会报错或截断 |
| 单段上限 `SEG_MAX` | 15s | 实测 10s、20s 都能原长出片；15s 留余量 |
| 切段方式 | 均分 | 避免末段只剩 1–2 秒，动作断裂或被拒 |
| `resolution` | `720p` | 成片统一 720×1280，24fps |
| `generate_audio` | `false` | 不让模型配乐，拼接时用原片 BGM 铺回 |

当前 38 个模板：24 条单段、14 条多段（两段或三段，自动均分）。更长的视频会自动切更多段，比如 60s 切成 4 段。

### 实测数据（2026-10-25）

| 原片时长 | 成片时长 | 结果 |
|---|---|---|
| 10s | 9.7s | 成功，换人正常 |
| 20s | 19.7s | 成功，换人正常 |
| 15s | — | 被拒：参考视频被判定含真人 |
| 两段拼接（离线） | 26.8s | 成功，音轨对齐 |

## 四、抖音视频怎么来的

`tools/douyin-fetch.mjs` 的做法：

1. 热榜：`douyin.com/aweme/v1/web/hot/search/list` 公开接口，取 50 条热点，用关键词（舞、卡点、手势、变装、二创等）筛出可模仿类。
2. 热点页、话题页、同款 BGM 页：用本机 Chrome 无头打开，通过 CDP 读页面自己发出的接口响应，拿到视频 ID、无水印地址、时长、点赞数。
3. 下载：按码率从高到低选无水印地址。

为什么不用开源下载器：yt-dlp 的 Douyin 解析器需要新鲜 cookie（实测报错 `Fresh cookies are needed`）；抖音接口有 `a_bogus` 签名，自己逆向成本高，而且会随时变。用真实浏览器让页面自己签名最稳，免登录。

```bash
node tools/douyin-fetch.mjs discover               # 热榜 → 候选池 out/candidates.json
node tools/douyin-fetch.mjs download <视频id...>    # 下载到 out/raw/
PICKS=picks.json RAW=out/raw node tools/prepare-templates.mjs   # 生成模板
```

`prepare-templates.mjs` 只负责转码和切段。分段要上传到供应商能访问的公网存储，再把地址写进 `segments[].remote`（见第六节第 2 条）。

## 五、部署（给研发）

| 项 | 要求 |
|---|---|
| 运行时 | Node 20+，ffmpeg |
| 端口 | 8788（`PORT`），前面挂 Nginx 反代到对外 8787/80，并做 HTTPS |
| 持久化 | `data/` 目录（任务状态、成片），要挂盘、要备份 |
| 出网 | 要能访问 `api.37ae.com`、`uguu.se`（照片中转）、火山 TOS（成片下载） |
| 公网 | 分段和照片的地址必须供应商可访问（供应商从公网拉取） |

systemd 示例：

```ini
[Service]
WorkingDirectory=/opt/recast/app
EnvironmentFile=/opt/recast/app/.env
ExecStart=/usr/bin/node server.mjs
Restart=always
```

## 六、已知风险与上线前必须做

1. **真人检测**：抖音原片都是真人出镜，供应商会检测参考视频是否含真人，同一路径下 15s 那条被拒了。代码已改成先把视频登记为素材资产再引用（和照片过检的方式一样），但还没实测（账户欠费）。如果仍被拒，需要找 37ae 开通真人视频授权。
2. **分段地址（已解决，2026-11-12）**：原用飞书 CDN 签名地址，约 2026-11-24 过期。已全部 53 段改为应用服务器自托管地址 `http://<服务器IP>/assets/dy/seg/<文件>.mp4`（nginx 直接服务、支持 Range、永不过期）；已通过素材登记拉取测试 + 4s 模板端到端生成验证（126 秒出片）。量大之后如需 CDN 加速，再迁 COS/TOS，改 `remote` 一处即可。
3. **照片中转**：照片经第三方图床 uguu.se（3 小时过期），隐私不合规，要换成自有存储。
4. **版权**：模板来自抖音公开视频，仅限内部 demo，对外上线要取得授权或换成自有素材。
5. **成本**：费用按秒计，长视频分段后总时长不变，但任务数变多。
6. **账户余额**：2026-10-25 16:13 起 37ae 返回 `Organization balance exhausted`，需要充值。

## 七、验收

```bash
node tools/e2e.mjs public/assets/portrait-0.jpg dy-7693413395038506633 dy-7698640375438642466
# 短（4s，1 段）+ 长（27s，2 段）各一条，成片在 e2e-out/
```

## 引擎：wan3.0-video-HW（当前默认）

`VIDEO_ENGINE=wan3` 走万相 3.0，比 seedance 2.5 便宜。和 seedance 的差异（实测确认）：

| 项 | seedance 2.5 | wan3.0-video-HW |
|---|---|---|
| 参数结构 | `params.content` 数组 | `params.input.prompt` + `params.input.media` |
| 照片 | 素材库 `asset://` | 只认 http(s)，走图床直接给 URL |
| 参考视频 | `asset://` 或 URL | 只认 http(s) |
| 时长 | `-1` 跟随原片 | 有视频输入时「输入 + 输出 ≤ 30s」，用 `-1` 智能时长 |
| 结果地址 | `result.artifacts[].url` | `result.video.url` |
| 提示词指代 | 图片1 / 视频1 | 图1 / 视频1（已自动转换） |

切换只需改 `.env` 里一行 `VIDEO_ENGINE=wan3|seedance`，不用改代码。

实测（2026-10-26，线上 115.190.137.98）：
- 4s 单片：生成 220s，输出 4.42s，人脸/服饰/场景保持，720x1280 带原声
- 15s 两段拼接：生成 380s，输出 15.05s，接缝处同一人同一套衣服，无明显漂移

供应商回的 `usage` 里 `totalSeconds = inputSeconds + outputSeconds`，4s 输出记了 8 秒。
如果按 totalSeconds 计费，15s 长视频实际按 30 秒算，这点要和 37ae 确认。
