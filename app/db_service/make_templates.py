"""一次性：把 12 条 TOS 样本模板写入 demo-templates.json 并同步进 MySQL。

数据流（项目约定）：demo-templates.json 是唯一真相源
  - 前端渲染直接 fetch 该文件
  - Node server.mjs loadTemplates() 读它做生成
  - 容器启动 crud.sync_templates() 把它 upsert 进 templates/template_segments 表
本脚本追加 12 条 cover-N.jpg + sample-N.mp4 配对的 TOS 模板，然后立即用同一函数同步 DB。
"""
import asyncio
import json
from pathlib import Path

import crud
from database import SessionLocal

HERE = Path(__file__).resolve().parent
JSON_PATH = HERE.parent / "public" / "demo-templates.json"
BASE = "https://tostest.aiaj.cc/"

templates_new = []
for i in range(12):
    video = f"{BASE}recastvideo/sample-{i}.mp4"
    templates_new.append({
        "id": f"tos-sample-{i}",
        "title": f"云端样片 {i + 1:02d}",
        "category": "生活",
        "likes": 0,
        "duration": 3,
        "cover": f"{BASE}recastpic/cover-{i}.jpg",
        "video": video,
        "author": "@RECAST",
        "platform": "RECAST",
        "sourceUrl": "",
        "isDemo": True,
        "isTest": False,
        "available": True,
        "multiple": False,
        "targetDescription": "画面中唯一的主要人物",
        "originalCaption": "RECAST 云端样片",
        "gender": "unknown",
        "framing": "half_body",
        "motion": "medium",
        # 注意：不写 addedAt → added_at=None → 人工模板，不会被启动同步自动下线
        "status": "online",
        "segments": [
            {"index": 1, "start": 0, "duration": 3.0, "url": video, "remote": video}
        ],
    })

items = json.loads(JSON_PATH.read_text(encoding="utf-8"))
existing_ids = {t["id"] for t in items}
added = [t for t in templates_new if t["id"] not in existing_ids]
if not added:
    print("JSON 已包含全部 12 条 TOS 模板，跳过写入")
else:
    items.extend(added)
    # 原文件含 lone surrogate（作者名 emoji 半代理），encode 阶段忽略以保证合法 UTF-8
    text = json.dumps(items, ensure_ascii=False, indent=1)
    JSON_PATH.write_bytes(text.encode("utf-8", "ignore"))
    print(f"demo-templates.json：{len(items) - len(added)} → {len(items)} 条（新增 {len(added)}）")


async def sync_db():
    items = json.loads(JSON_PATH.read_text(encoding="utf-8"))
    async with SessionLocal() as session:
        try:
            stat = await crud.sync_templates(session, items)
            await session.commit()
            print(f"DB 同步完成：{stat}")
        except Exception as e:
            await session.rollback()
            raise SystemExit(f"同步失败: {e}")
    # 验证
    from sqlalchemy import text
    async with SessionLocal() as session:
        res = await session.execute(text("SELECT COUNT(*) FROM templates"))
        print("templates 行数:", res.scalar())
        res = await session.execute(text("SELECT COUNT(*) FROM template_segments"))
        print("template_segments 行数:", res.scalar())
        res = await session.execute(text(
            "SELECT id, cover, video FROM templates WHERE id LIKE 'tos-sample-%' LIMIT 3"
        ))
        for r in res.fetchall():
            print(" ", r)
        res = await session.execute(text(
            "SELECT template_id, local_url, remote_url FROM template_segments WHERE template_id LIKE 'tos-sample-%' LIMIT 2"
        ))
        for r in res.fetchall():
            print(" ", r)
    await session.close()


asyncio.run(sync_db())
