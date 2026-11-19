"""RECAST 数据服务：FastAPI + SQLAlchemy 2.0 AsyncSession + MySQL。

定位：项目唯一持久化层。Node（server.mjs）通过 http://127.0.0.1:8790/internal/* 调用，
不再读写 data/tasks/*.json 与 data/video-assets.json。

启动（开发）：
  cd app/db_service && python -m uvicorn main:app --host 127.0.0.1 --port 8790
启动（生产，systemd）：
  python -m uvicorn main:app --host 127.0.0.1 --port 8790 --workers 2
"""
import json
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

import crud
from config import get_settings
from database import SessionLocal, engine, get_session
from schemas import (MergeFail, MergeFinish, SegmentsBulkPatch, TaskCreate, TaskPatch,
                     VideoAssetIn, VideoAssetOut)

settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    # 建表（幂等）：demo 阶段用 create_all，后续演进换 Alembic 迁移
    from models import Base
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    # create_all 只建新表、不给已有表加列：assetId 字段在这里幂等补齐
    await _ensure_columns()
    # 启动时把模板 JSON 同步进库（文件仍是离线采集的落地物，库做查询/关联）
    n = await sync_templates_from_file()
    print(f"[db-service] 就绪：表已建，模板同步 {n}")
    yield
    await engine.dispose()


async def _ensure_columns() -> None:
    """对已有生产表幂等补列（列存在则跳过）：templates/template_segments/video_assets 的 assetId 字段。"""
    ddl = [
        ("templates", "asset_id", "ALTER TABLE templates ADD COLUMN asset_id VARCHAR(128) NOT NULL DEFAULT ''"),
        ("template_segments", "asset_id", "ALTER TABLE template_segments ADD COLUMN asset_id VARCHAR(128) NOT NULL DEFAULT ''"),
        ("video_assets", "asset_id", "ALTER TABLE video_assets ADD COLUMN asset_id VARCHAR(128) NOT NULL DEFAULT ''"),
        ("video_assets", "asset_type", "ALTER TABLE video_assets ADD COLUMN asset_type VARCHAR(16) NOT NULL DEFAULT 'Video'"),
    ]
    async with engine.begin() as conn:
        for table, column, stmt in ddl:
            res = await conn.execute(text(
                "SELECT COUNT(*) FROM information_schema.COLUMNS "
                "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :t AND COLUMN_NAME = :c"
            ), {"t": table, "c": column})
            if not res.scalar():
                await conn.execute(text(stmt))
                print(f"[db-service] 迁移：{table}.{column} 已添加")


async def sync_templates_from_file() -> int | None:
    p = Path(settings.templates_file)
    if not p.is_absolute():
        p = Path(__file__).parent / p
    if not p.exists():
        return None
    try:
        items = json.loads(p.read_text(encoding="utf-8"))
    except Exception as e:
        print(f"[db-service] 模板 JSON 解析失败：{e}")
        return None
    async with SessionLocal() as session:
        try:
            stat = await crud.sync_templates(session, items)
            await session.commit()
            return stat["templates"]
        except Exception as e:
            await session.rollback()
            print(f"[db-service] 模板同步失败：{e}")
            return None


async def guard(x_internal_token: str | None = Header(default=None)) -> None:
    """内部令牌可选：配置了就强校验；未配置只靠 127.0.0.1 绑定隔离。"""
    if settings.internal_token and x_internal_token != settings.internal_token:
        raise HTTPException(status_code=401, detail="invalid internal token")


app = FastAPI(title="RECAST DB Service", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/healthz")
async def healthz():
    try:
        async with SessionLocal() as session:
            await session.execute(text("SELECT 1"))
        return {"ok": True, "db": True}
    except Exception as e:
        raise HTTPException(status_code=503, detail=f"db unavailable: {e}")


@app.post("/internal/tasks", status_code=201, dependencies=[Depends(guard)])
async def create_task(data: TaskCreate, session: AsyncSession = Depends(get_session)):
    task = await crud.create_task(session, data)
    return task


@app.get("/internal/tasks/active", dependencies=[Depends(guard)])
async def list_active(max_age_sec: int = Query(7200), limit: int = Query(200, le=500),
                      session: AsyncSession = Depends(get_session)):
    return await crud.list_active_tasks(session, max_age_sec, limit)


@app.get("/internal/tasks/{task_id}", dependencies=[Depends(guard)])
async def get_task(task_id: str, session: AsyncSession = Depends(get_session)):
    task = await crud.get_task(session, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="task not found")
    return task


@app.patch("/internal/tasks/{task_id}", dependencies=[Depends(guard)])
async def patch_task(task_id: str, data: TaskPatch, session: AsyncSession = Depends(get_session)):
    task = await crud.patch_task(session, task_id, data)
    if not task:
        raise HTTPException(status_code=404, detail="task not found")
    return task


@app.put("/internal/tasks/{task_id}/segments", dependencies=[Depends(guard)])
async def update_segments(task_id: str, data: SegmentsBulkPatch,
                          session: AsyncSession = Depends(get_session)):
    ok = await crud.update_segments(session, task_id, data.segments)
    if not ok:
        raise HTTPException(status_code=404, detail="task not found")
    return {"updated": len(data.segments)}


@app.post("/internal/tasks/{task_id}/merge/claim", dependencies=[Depends(guard)])
async def claim_merge(task_id: str, session: AsyncSession = Depends(get_session)):
    if not await crud.get_task(session, task_id):
        raise HTTPException(status_code=404, detail="task not found")
    claimed = await crud.claim_merge(session, task_id)
    return {"claimed": claimed}


@app.post("/internal/tasks/{task_id}/merge/finish", dependencies=[Depends(guard)])
async def finish_merge(task_id: str, data: MergeFinish, session: AsyncSession = Depends(get_session)):
    ok = await crud.finish_merge(session, task_id, data.finalFile)
    if not ok:
        raise HTTPException(status_code=404, detail="task not found")
    return {"ok": True}


@app.post("/internal/tasks/{task_id}/merge/fail", dependencies=[Depends(guard)])
async def fail_merge(task_id: str, data: MergeFail, session: AsyncSession = Depends(get_session)):
    ok = await crud.fail_merge(session, task_id, data.error)
    if not ok:
        raise HTTPException(status_code=404, detail="task not found")
    return {"ok": True}


@app.post("/internal/video-assets", response_model=VideoAssetOut, dependencies=[Depends(guard)])
async def upsert_video_asset(data: VideoAssetIn, session: AsyncSession = Depends(get_session)):
    out = await crud.get_or_create_video_asset(session, data.srcUrl, data.assetUri, data.assetId, data.assetType)
    return VideoAssetOut(srcUrl=data.srcUrl, assetUri=out["assetUri"], assetId=out["assetId"])


@app.get("/internal/video-assets", dependencies=[Depends(guard)])
async def get_video_asset(src_url: str = Query(alias="srcUrl"), session: AsyncSession = Depends(get_session)):
    from sqlalchemy import select
    from models import VideoAsset
    res = await session.execute(select(VideoAsset).where(VideoAsset.src_url == src_url))
    hit = res.scalar_one_or_none()
    if not hit:
        raise HTTPException(status_code=404, detail="not found")
    return VideoAssetOut(srcUrl=hit.src_url, assetUri=hit.asset_uri, assetId=hit.asset_id)


@app.post("/internal/templates/sync", dependencies=[Depends(guard)])
async def sync_templates():
    n = await sync_templates_from_file()
    return {"synced": n}


# ---- 用户照片 → 自家 TOS 公网 URL（供应商素材登记要求 HTTP URL）----
# 取代对免费图床 uguu.se 的强依赖：uguu 挂掉时照片登记链路整体不可用（线上 ASSET_FAILED 根因之一）。
# 配置：容器内来自 ENV（Dockerfile 烘焙），本地从 ../.env（config.Settings）。
import base64 as _base64
import io as _io
import re as _re
import uuid as _uuid

from pydantic import BaseModel as _BaseModel

TOS_AK = settings.tos_access_key
TOS_SK = settings.tos_secret_key
TOS_ENDPOINT = settings.tos_endpoint
TOS_REGION = settings.tos_region
TOS_BUCKET = settings.tos_bucket_name
TOS_BASE = settings.tos_base_url.rstrip("/")
TOS_PIC_KEY = settings.tos_pic_key

_tos_client = None


def _tos():
    global _tos_client
    if _tos_client is None:
        import tos
        _tos_client = tos.TosClientV2(TOS_AK, TOS_SK, TOS_ENDPOINT, TOS_REGION)
    return _tos_client


class _PhotoUrlIn(_BaseModel):
    dataUrl: str


class _PhotoUrlOut(_BaseModel):
    url: str


@app.post("/internal/photo-url", response_model=_PhotoUrlOut, dependencies=[Depends(guard)])
def photo_url(data: _PhotoUrlIn):
    """用户照片 dataURL → TOS recastpic/user/<uuid>.<ext> 公网 URL。Node 拿 URL 去做素材登记。"""
    m = _re.match(r"^data:(image/[a-zA-Z]+);base64,(.+)$", data.dataUrl)
    if not m:
        raise HTTPException(400, "invalid data url")
    ctype, b64 = m.group(1), m.group(2)
    ext = "jpg" if ctype == "image/jpeg" else ctype.split("/")[1]
    if not (TOS_AK and TOS_SK and TOS_BUCKET and TOS_BASE):
        raise HTTPException(503, "tos not configured")
    key = f"{TOS_PIC_KEY}/user/{_uuid.uuid4().hex}.{ext}"
    try:
        _tos().put_object(TOS_BUCKET, key, content=_io.BytesIO(_base64.b64decode(b64)), content_type=ctype)
    except Exception as e:
        raise HTTPException(502, f"tos upload failed: {e}")
    return _PhotoUrlOut(url=f"{TOS_BASE}/{key}")


class _TosUploadOut(_BaseModel):
    url: str


@app.post("/internal/tos-upload", response_model=_TosUploadOut, dependencies=[Depends(guard)])
async def tos_upload(request: Request, key: str, content_type: str = "video/mp4"):
    """二进制 body → TOS（key 为完整对象键）。成片持久化用：跨实例可见、容器重建不丢。

    put_object 是同步 SDK 调用，放线程池执行避免阻塞事件循环。
    """
    if not key or "/" not in key or ".." in key or key.startswith("/"):
        raise HTTPException(400, "invalid key")
    if not (TOS_AK and TOS_SK and TOS_BUCKET and TOS_BASE):
        raise HTTPException(503, "tos not configured")
    data = await request.body()
    if not data:
        raise HTTPException(400, "empty body")
    from starlette.concurrency import run_in_threadpool

    def _put():
        _tos().put_object(TOS_BUCKET, key, content=_io.BytesIO(data), content_type=content_type)

    try:
        await run_in_threadpool(_put)
    except Exception as e:
        raise HTTPException(502, f"tos upload failed: {e}")
    return _TosUploadOut(url=f"{TOS_BASE}/{key}")
