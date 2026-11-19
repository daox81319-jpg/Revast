"""迁移 200 条 dy-* 模板素材到 TOS（幂等可续跑，进度写 migrate_progress.log）。

Phase A: 200 封面  本地 -> recastpic/dy/<id>.jpg
Phase B: 200 全片  本地 -> recastvideo/dy/<id>.mp4
Phase C: 315 分段  旧服务器(115.190.137.98)下载 -> seg_cache -> recastvideo/dy/seg/<name>
         下载失败时 ffmpeg 按_json start/duration 从全片兜底切分（-c copy）
Phase D: HEAD 全量验证

规则：TOS 对象已存在即跳过（单次 PUT 原子，存在即完整）；重跑自动续传。
"""
import json
import os
import subprocess
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import tos

AK = "AKLTMjAyMDJkODc1YjM1NDcyZmFkNTVjODY1MDgyZjgwZWI"
SK = "WlRSbE9EZGtOVEF4WmpFeU5HTTNZMkk0TnpSbVlqazRPVFZqT1RrMU9XTQ=="
ENDPOINT = "tos-cn-beijing.volces.com"
REGION = "cn-beijing"
BUCKET = "aiajplatform-test-tos"
OLD_SEG = "http://115.190.137.98/assets/dy/seg/"

ROOT = Path(r"d:\projectCode\liao\Revast\模板原片-200条")
SRC = ROOT / "模板原片"
CACHE = ROOT / "seg_cache"
JSON_PATH = Path(__file__).resolve().parent.parent / "public" / "demo-templates.json"
LOG = Path(__file__).resolve().parent / "migrate_progress.log"

client = tos.TosClientV2(AK, SK, ENDPOINT, REGION)


def log(msg: str) -> None:
    line = f"[{time.strftime('%H:%M:%S')}] {msg}"
    print(line, flush=True)
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(line + "\n")


def tos_has(key: str) -> bool:
    try:
        client.head_object(BUCKET, key)
        return True
    except Exception:
        return False


def upload(key: str, path: Path, ctype: str) -> str:
    """已存在跳过；否则上传。返回 SKIP/UP。"""
    if tos_has(key):
        return "SKIP"
    for attempt in range(3):
        try:
            client.put_object_from_file(BUCKET, key, str(path), content_type=ctype)
            return "UP"
        except Exception as e:
            if attempt == 2:
                raise
            time.sleep(2 * (attempt + 1))
    return "FAIL"


def download_seg(name: str, full_mp4: Path, start: float, dur: float) -> Path:
    """旧服务器下载分段到缓存；失败用 ffmpeg 从全片切分兜底。返回缓存文件路径。"""
    cached = CACHE / name
    if cached.exists() and cached.stat().st_size > 0:
        return cached
    CACHE.mkdir(exist_ok=True)
    tmp = CACHE / (name + ".tmp")
    # 1) 旧服务器下载
    for attempt in range(3):
        try:
            req = urllib.request.Request(OLD_SEG + name, headers={"User-Agent": "recast-migrate/1.0"})
            with urllib.request.urlopen(req, timeout=120) as r, open(tmp, "wb") as f:
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk:
                        break
                    f.write(chunk)
            if tmp.stat().st_size > 0:
                os.replace(tmp, cached)
                return cached
        except Exception:
            if tmp.exists():
                tmp.unlink()
            time.sleep(2 * (attempt + 1))
    # 2) ffmpeg 兜底：按 JSON start/duration 从全片 stream-copy 切分
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-ss", str(start), "-i", str(full_mp4),
           "-t", str(dur + 0.5), "-c", "copy", str(tmp)]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode == 0 and tmp.exists() and tmp.stat().st_size > 0:
        os.replace(tmp, cached)
        log(f"  FFmpeg fallback OK: {name}")
        return cached
    if tmp.exists():
        tmp.unlink()
    raise RuntimeError(f"seg {name} download+ffmpeg both failed: {r.stderr[-200:]}")


def main() -> None:
    t0 = time.time()
    items = json.loads(JSON_PATH.read_text(encoding="utf-8"))
    dy = [t for t in items if t["id"].startswith("dy-")]
    assert len(dy) == 200, f"expect 200 dy templates, got {len(dy)}"

    seg_jobs = []  # (name, full_mp4, start, dur)
    for t in dy:
        mid = t["id"].removeprefix("dy-")
        for s in t.get("segments") or []:
            seg_jobs.append((s["url"].split("/")[-1], SRC / f"{mid}.mp4", float(s["start"]), float(s["duration"])))
    log(f"jobs: 200 covers + 200 videos + {len(seg_jobs)} segs")

    # ---- Phase A+B: 本地封面上传 ----
    stat = {"UP": 0, "SKIP": 0}
    fails = []

    def up_cover(t):
        mid = t["id"].removeprefix("dy-")
        return upload(f"recastpic/dy/{mid}.jpg", SRC / f"{mid}.jpg", "image/jpeg")

    with ThreadPoolExecutor(6) as ex:
        futs = {ex.submit(up_cover, t): t["id"] for t in dy}
        for f in as_completed(futs):
            try:
                stat[f.result()] += 1
            except Exception as e:
                fails.append((futs[f], str(e)[:100]))
    log(f"Phase A covers: UP={stat['UP']} SKIP={stat['SKIP']} FAIL={len(fails)} {fails[:3]}")

    # ---- Phase B: 本地全片上传 ----
    stat = {"UP": 0, "SKIP": 0}
    fails = []

    def up_video(t):
        mid = t["id"].removeprefix("dy-")
        return upload(f"recastvideo/dy/{mid}.mp4", SRC / f"{mid}.mp4", "video/mp4")

    with ThreadPoolExecutor(6) as ex:
        futs = {ex.submit(up_video, t): t["id"] for t in dy}
        for f in as_completed(futs):
            try:
                stat[f.result()] += 1
            except Exception as e:
                fails.append((futs[f], str(e)[:100]))
    log(f"Phase B videos: UP={stat['UP']} SKIP={stat['SKIP']} FAIL={len(fails)} {fails[:3]}")

    # ---- Phase C: 分段 下载+上传 ----
    stat = {"UP": 0, "SKIP": 0, "CACHE": 0}
    fails = []

    def up_seg(job):
        name, full_mp4, start, dur = job
        path = download_seg(name, full_mp4, start, dur)
        return upload(f"recastvideo/dy/seg/{name}", path, "video/mp4")

    with ThreadPoolExecutor(6) as ex:
        futs = {ex.submit(up_seg, j): j[0] for j in seg_jobs}
        done = 0
        for f in as_completed(futs):
            done += 1
            if done % 50 == 0:
                log(f"  segs progress {done}/{len(seg_jobs)}")
            try:
                stat[f.result()] += 1
            except Exception as e:
                fails.append((futs[f], str(e)[:100]))
    log(f"Phase C segs: UP={stat['UP']} SKIP={stat['SKIP']} FAIL={len(fails)} {fails[:5]}")

    # ---- Phase D: 全量 HEAD 验证 ----
    keys = [f"recastpic/dy/{t['id'].removeprefix('dy-')}.jpg" for t in dy]
    keys += [f"recastvideo/dy/{t['id'].removeprefix('dy-')}.mp4" for t in dy]
    keys += [f"recastvideo/dy/seg/{j[0]}" for j in seg_jobs]

    def head_ok(k):
        return tos_has(k)

    missing = []
    with ThreadPoolExecutor(8) as ex:
        for k, ok in zip(keys, ex.map(head_ok, keys)):
            if not ok:
                missing.append(k)
    log(f"Phase D verify: {len(keys) - len(missing)}/{len(keys)} present, missing={len(missing)}")
    for k in missing[:10]:
        log(f"  MISSING {k}")
    log(f"total elapsed {time.time() - t0:.0f}s")
    if missing:
        raise SystemExit(f"FAIL: {len(missing)} objects missing, re-run to resume")
    log("ALL DONE - ready for path update (update_dy_paths.py)")


if __name__ == "__main__":
    main()
