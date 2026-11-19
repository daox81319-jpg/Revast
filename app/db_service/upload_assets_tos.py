"""一次性：上传 app/public/assets 全部图片/视频到火山 TOS（aiajplatform-test-tos 桶）。

- 图片(jpg/png) → recastpic/<文件名>，公网 https://tostest.aiaj.cc/recastpic/<文件名>
- 视频(mp4)    → recastvideo/<文件名>，公网 https://tostest.aiaj.cc/recastvideo/<文件名>
- 幂等：同名对象直接覆盖。输出 url 清单存 tos-urls.json 供后续建模板用。
"""
import json
import mimetypes
from pathlib import Path

import tos

AK = "AKLTMjAyMDJkODc1YjM1NDcyZmFkNTVjODY1MDgyZjgwZWI"
SK = "WlRSbE9EZGtOVEF4WmpFeU5HTTNZMkk0TnpSbVlqazRPVFZqT1RrMU9XTQ=="
ENDPOINT = "tos-cn-beijing.volces.com"
REGION = "cn-beijing"
BUCKET = "aiajplatform-test-tos"
BASE = "https://tostest.aiaj.cc/"
PIC_KEY = "recastpic"
VIDEO_KEY = "recastvideo"

ASSETS = Path(__file__).resolve().parent.parent / "public" / "assets"

client = tos.TosClientV2(AK, SK, ENDPOINT, REGION)

# 先确认桶可访问（不可访问会抛 TosClientError/403）
try:
    client.head_bucket(BUCKET)
    print(f"bucket ok: {BUCKET}")
except Exception as e:
    raise SystemExit(f"bucket 不可访问: {e}")

results = {}
files = sorted([p for p in ASSETS.iterdir() if p.is_file()])
for p in files:
    ext = p.suffix.lower()
    if ext in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
        key, ctype = f"{PIC_KEY}/{p.name}", mimetypes.guess_type(p.name)[0] or "image/jpeg"
    elif ext in (".mp4", ".mov", ".webm"):
        key, ctype = f"{VIDEO_KEY}/{p.name}", mimetypes.guess_type(p.name)[0] or "video/mp4"
    else:
        print(f"跳过不支持的类型: {p.name}")
        continue
    client.put_object_from_file(BUCKET, key, p, content_type=ctype)
    url = BASE + key
    results[p.name] = url
    print(f"OK {key}  ({p.stat().st_size/1024/1024:.2f} MB)")

out = Path(__file__).resolve().parent / "tos-urls.json"
out.write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding="utf-8")
print(f"\n共上传 {len(results)} 个对象，清单 → {out.name}")
