"""一次性回填：把全部模板分段 + 模板全片登记进 37ae 素材库，assetId 落库（幂等可续跑）。

- template_segments.asset_id ← material/upload(assetType=Video, url=remote_url)
- templates.asset_id         ← material/upload(assetType=Video, url=video)
- video_assets               ← 注册表（原始 assetId + assetUri + assetType）；旧库行顺带补 asset_id
- 已登记（video_assets 命中 src_url）自动跳过 API 调用，重跑安全。

前置：先重启数据服务让 _ensure_columns 补齐新列，再运行本脚本。
用法：cd app/db_service && python backfill_assets.py
"""
import asyncio
import json
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from sqlalchemy import select, update
from sqlalchemy.dialects.mysql import insert as mysql_insert

from database import SessionLocal
from models import Template, TemplateSegment, VideoAsset, now_ms

# ---- 供应商配置：从 app/.env 读 ----
ENV = {}
for line in (Path(__file__).resolve().parent.parent / ".env").read_text(encoding="utf-8").splitlines():
    line = line.strip()
    if line and not line.startswith("#") and "=" in line:
        k, v = line.split("=", 1)
        ENV[k.strip()] = v.strip()

API_BASE = ENV.get("VIDEO_API_BASE", "https://api.37ae.com").rstrip("/")
KEY = ENV["VIDEO_API_KEY"]
MATERIAL_KEY = ENV.get("VIDEO_MATERIAL_KEY", "SCK_Y")
WORKERS = 3
PACE = 1.2  # 相邻上传调用最小间隔（秒）；供应商限流实测约 100 个突发后 429
LOG = Path(__file__).resolve().parent / "backfill_assets.log"


def log(msg: str) -> None:
    line = f"[{time.strftime('%H:%M:%S')}] {msg}"
    print(line, flush=True)
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(line + "\n")


def api(path: str, payload: dict) -> dict:
    req = urllib.request.Request(
        API_BASE + path,
        data=json.dumps(payload).encode(),
        headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        return {"_status": e.code, "_body": e.read().decode("utf-8", "ignore")[:300]}
    except Exception as e:
        return {"_status": 0, "_body": str(e)[:300]}


def create_group() -> str:
    r = api("/api/v1/material/group/create", {
        "materialKey": MATERIAL_KEY, "name": "RECAST backfill",
        "projectName": "default", "groupType": "AIGC",
    })
    gid = r.get("data", {}).get("groupId")
    if not gid:
        raise SystemExit(f"group/create failed: {r}")
    return gid


# 全局节流：相邻上传 API 调用至少间隔 PACE 秒（供应商限流：上传过于频繁）
_PACE_LOCK = threading.Lock()
_PACE_LAST = {"t": 0.0}


def _paced() -> None:
    while True:
        with _PACE_LOCK:
            now = time.time()
            wait = PACE - (now - _PACE_LAST["t"])
            if wait <= 0:
                _PACE_LAST["t"] = now
                return
        time.sleep(wait)


def register(group_id: str, url: str, name: str):
    for attempt in range(7):
        _paced()
        r = api("/api/v1/material/upload", {
            "materialKey": MATERIAL_KEY, "groupId": group_id,
            "url": url, "assetType": "Video", "name": name,
        })
        aid = r.get("data", {}).get("assetId")
        if aid:
            return aid, None
        if r.get("_status") == 429:  # 限流：退避后重试
            time.sleep(20 + attempt * 10)
            continue
        return None, r
    return None, r


async def read_targets():
    """读待登记清单 + 既有注册表。返回（分段行, 模板行, {src_url: asset_id}）。"""
    async with SessionLocal() as session:
        res = await session.execute(
            select(TemplateSegment.template_id, TemplateSegment.seg_index, TemplateSegment.remote_url)
            .where(TemplateSegment.asset_id == "", TemplateSegment.remote_url.like("http%"))
        )
        segs = [(r.template_id, r.seg_index, r.remote_url) for r in res]
        res = await session.execute(
            select(Template.id, Template.video)
            .where(Template.asset_id == "", Template.video.like("http%"))
        )
        tpls = [(r.id, r.video) for r in res]
        res = await session.execute(select(VideoAsset.src_url, VideoAsset.asset_id, VideoAsset.asset_uri))
        registry = {}
        for r in res:
            registry[r.src_url] = r.asset_id or r.asset_uri.removeprefix("asset://")
    return segs, tpls, registry


async def write_results(seg_hits, tpl_hits, registry_new, legacy_fill):
    """落库：注册表 upsert（ON DUPLICATE KEY）+ 段/模板行回填 + 旧库行补 asset_id。"""
    async with SessionLocal() as session:
        try:
            for src_url, asset_id in registry_new:
                aid = asset_id.removeprefix("asset://")
                stmt = mysql_insert(VideoAsset).values(
                    src_url=src_url, asset_uri=f"asset://{aid}", asset_id=aid,
                    asset_type="Video", created_at=now_ms(),
                ).on_duplicate_key_update(asset_id=aid, asset_uri=f"asset://{aid}")
                await session.execute(stmt)
            for (tid, idx), asset_id in seg_hits.items():
                await session.execute(
                    update(TemplateSegment)
                    .where(TemplateSegment.template_id == tid, TemplateSegment.seg_index == idx)
                    .values(asset_id=asset_id)
                )
            for tid, asset_id in tpl_hits.items():
                await session.execute(update(Template).where(Template.id == tid).values(asset_id=asset_id))
            for src_url, asset_id in legacy_fill:
                await session.execute(
                    update(VideoAsset).where(VideoAsset.src_url == src_url, VideoAsset.asset_id == "")
                    .values(asset_id=asset_id)
                )
            await session.commit()
        except Exception:
            await session.rollback()
            raise


async def verify():
    async with SessionLocal() as session:
        res = await session.execute(select(TemplateSegment.asset_id, TemplateSegment.remote_url))
        seg_rows = list(res)
        seg_ok = sum(1 for r in seg_rows if r.asset_id and r.remote_url.startswith("http"))
        seg_miss = sum(1 for r in seg_rows if not r.asset_id and r.remote_url.startswith("http"))
        res = await session.execute(select(Template.asset_id, Template.video))
        tpl_rows = list(res)
        tpl_ok = sum(1 for r in tpl_rows if r.asset_id and r.video.startswith("http"))
        tpl_miss = sum(1 for r in tpl_rows if not r.asset_id and r.video.startswith("http"))
        va = (await session.execute(select(VideoAsset))).scalars().all()
    return {"seg_ok": seg_ok, "seg_miss": seg_miss, "tpl_ok": tpl_ok, "tpl_miss": tpl_miss,
            "registry_rows": len(va), "registry_with_id": sum(1 for v in va if v.asset_id)}


def main():
    t0 = time.time()
    segs, tpls, registry = asyncio.run(read_targets())
    log(f"targets: segments={len(segs)} templates={len(tpls)} registry_hits={len(registry)}")
    if not segs and not tpls:
        log("nothing to do")
        return

    group_id = create_group()
    log(f"group ready: {group_id}")

    # 待 API 登记的（注册表未命中）；命中的直接回填行
    seg_hits, tpl_hits = {}, {}
    registry_new, legacy_fill = [], []
    seg_todo, tpl_todo = [], []
    for tid, idx, url in segs:
        if url in registry:
            seg_hits[(tid, idx)] = registry[url]
            legacy_fill.append((url, registry[url]))
        else:
            seg_todo.append((tid, idx, url))
    for tid, url in tpls:
        if url in registry:
            tpl_hits[tid] = registry[url]
            legacy_fill.append((url, registry[url]))
        else:
            tpl_todo.append((tid, url))
    log(f"from registry: segments={len(seg_hits)} templates={len(tpl_hits)}; api todo: seg={len(seg_todo)} tpl={len(tpl_todo)}")

    failures = []
    done = 0
    total = len(seg_todo) + len(tpl_todo)
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futs = {}
        for tid, idx, url in seg_todo:
            futs[pool.submit(register, group_id, url, f"RECAST seg {tid}#{idx}")] = ("seg", tid, idx, url)
        for tid, url in tpl_todo:
            futs[pool.submit(register, group_id, url, f"RECAST full {tid}")] = ("tpl", tid, None, url)
        for fut in as_completed(futs):
            kind, tid, idx, url = futs[fut]
            try:
                asset_id, err = fut.result()
            except Exception as e:
                asset_id, err = None, {"_body": str(e)[:200]}
            if asset_id:
                done += 1
                registry_new.append((url, asset_id))
                if kind == "seg":
                    seg_hits[(tid, idx)] = asset_id
                else:
                    tpl_hits[tid] = asset_id
            else:
                failures.append((kind, tid, idx, url, err))
            if done % 50 == 0 and done:
                log(f"progress: {done}/{total} registered, failures={len(failures)}")

    if failures:
        log(f"FAILURES ({len(failures)}):")
        for kind, tid, idx, url, err in failures[:20]:
            log(f"  [{kind}] {tid}#{idx} {url} -> {err}")

    asyncio.run(write_results(seg_hits, tpl_hits, registry_new, legacy_fill))
    stat = asyncio.run(verify())
    log(f"verify: {stat}")
    log(f"done in {time.time() - t0:.0f}s; failures={len(failures)} (rerun to retry)")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    main()
