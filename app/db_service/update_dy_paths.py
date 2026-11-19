"""把 200 条 dy-* 模板路径切换到 TOS（JSON 原子更新 + DB 同步 + 校验）。

映射：
  cover            assets/dy/<id>.jpg      -> https://tostest.aiaj.cc/recastpic/dy/<id>.jpg
  video            assets/dy/<id>.mp4      -> https://tostest.aiaj.cc/recastvideo/dy/<id>.mp4
  segments[].url   assets/dy/seg/<n>.mp4   -> https://tostest.aiaj.cc/recastvideo/dy/seg/<n>.mp4
  segments[].remote  http://115.190.137.98/... -> 同上
幂等：已是 TOS 路径的跳过。写 JSON 用 temp+replace 原子替换，防中断截断。
"""
import asyncio
import json
import os
from pathlib import Path

import crud
from database import SessionLocal, engine

HERE = Path(__file__).resolve().parent
JSON_PATH = HERE.parent / "public" / "demo-templates.json"
TMP_PATH = JSON_PATH.with_suffix(".json.tmp")
BASE = "https://tostest.aiaj.cc/"


def tos_urls(t: dict) -> dict:
    mid = t["id"].removeprefix("dy-")
    return {
        "cover": f"{BASE}recastpic/dy/{mid}.jpg",
        "video": f"{BASE}recastvideo/dy/{mid}.mp4",
        "seg": lambda name: f"{BASE}recastvideo/dy/seg/{name}",
    }


def update_json() -> int:
    items = json.loads(JSON_PATH.read_text(encoding="utf-8"))
    changed = 0
    for t in items:
        if not t["id"].startswith("dy-"):
            continue
        u = tos_urls(t)
        if t.get("cover") != u["cover"] or t.get("video") != u["video"]:
            t["cover"], t["video"] = u["cover"], u["video"]
        for s in t.get("segments") or []:
            name = (s.get("url") or "").split("/")[-1] or f"{t['id'].removeprefix('dy-')}-{s.get('index')}.mp4"
            s["url"] = s["remote"] = u["seg"](name)
        changed += 1
    # 原子写：temp -> 校验可解析 -> replace（防中断产生半截文件）
    text = json.dumps(items, ensure_ascii=False, indent=1)
    TMP_PATH.write_bytes(text.encode("utf-8", "ignore"))
    json.loads(TMP_PATH.read_text(encoding="utf-8"))  # 校验
    os.replace(TMP_PATH, JSON_PATH)
    print(f"JSON updated: {changed} dy-* templates -> TOS paths (total {len(items)})")
    return changed


async def sync_and_verify() -> None:
    items = json.loads(JSON_PATH.read_text(encoding="utf-8"))
    async with SessionLocal() as session:
        stat = await crud.sync_templates(session, items)
        await session.commit()
        print(f"DB sync: {stat}")
    from sqlalchemy import text
    async with SessionLocal() as session:
        # 1) 行数
        n_tpl = (await session.execute(text("SELECT COUNT(*) FROM templates"))).scalar()
        n_seg = (await session.execute(text("SELECT COUNT(*) FROM template_segments"))).scalar()
        print(f"rows: templates={n_tpl} segments={n_seg}")
        # 2) 残留旧路径检查（templates + segments 均不得再引用 assets/dy 或旧服务器）
        r1 = (await session.execute(text(
            "SELECT COUNT(*) FROM templates WHERE cover LIKE '%assets/dy%' OR video LIKE '%assets/dy%' "
            "OR cover LIKE '%115.190.137.98%' OR video LIKE '%115.190.137.98%'"
        ))).scalar()
        r2 = (await session.execute(text(
            "SELECT COUNT(*) FROM template_segments WHERE local_url LIKE '%assets/dy%' "
            "OR remote_url LIKE '%assets/dy%' OR local_url LIKE '%115.190.137.98%' OR remote_url LIKE '%115.190.137.98%'"
        ))).scalar()
        print(f"legacy refs remaining: templates={r1} segments={r2}")
        # 3) TOS 路径计数
        r3 = (await session.execute(text(
            "SELECT COUNT(*) FROM templates WHERE cover LIKE 'https://tostest.aiaj.cc/recastpic/dy/%'"
        ))).scalar()
        r4 = (await session.execute(text(
            "SELECT COUNT(*) FROM template_segments WHERE remote_url LIKE 'https://tostest.aiaj.cc/recastvideo/dy/seg/%'"
        ))).scalar()
        print(f"TOS paths: templates_cover={r3}/200 segments_remote={r4}/315")
        # 4) 样例
        for row in (await session.execute(text(
            "SELECT id, cover, video FROM templates WHERE id LIKE 'dy-%' ORDER BY id LIMIT 2"
        ))).fetchall():
            print(" ", row)
        for row in (await session.execute(text(
            "SELECT template_id, seg_index, local_url, remote_url FROM template_segments "
            "WHERE template_id LIKE 'dy-%' ORDER BY seg_index DESC LIMIT 2"
        ))).fetchall():
            print(" ", row)
        assert r1 == 0 and r2 == 0 and r3 == 200 and r4 == 315, "verification failed"
    await engine.dispose()
    print("VERIFY OK")


update_json()
asyncio.run(sync_and_verify())
