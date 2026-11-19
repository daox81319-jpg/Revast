"""异步 CRUD：所有并发安全的关键逻辑集中在这里。

并发设计：
1. 每个操作独立事务（FastAPI 依赖注入的 session），绝不跨请求共享会话；
2. 抢拼接锁用「条件原子 UPDATE」——UPDATE ... WHERE merge_claimed_at IS NULL OR 超时，
   返回 rowcount 即抢锁结果，多实例同时抢只有一个成功，无需分布式锁；
3. video_assets get-or-create 用唯一主键 + IntegrityError 捕获，两实例并发登记同一段
   只会写一条，后到者读到先到者的结果；
4. 段状态批量更新按 (task_id, seg_index) 唯一键 upsert；
5. 任务列表走 (state, created_at) 索引，后台轮询不扫全表。
"""
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError

from models import GenTask, GenTaskSegment, Template, TemplateSegment, VideoAsset, now_ms

MERGE_CLAIM_TIMEOUT_MS = 10 * 60 * 1000  # 抢锁 10 分钟未完成视为实例崩溃，允许接管
ACTIVE_STATES = ("queued", "running", "merging")


def clean(s) -> str:
    """清洗外部字符串：丢弃孤立代理对（半个 emoji 等），asyncmy 严格 UTF-8 否则报错。"""
    if not isinstance(s, str):
        return s
    return s.encode("utf-8", "ignore").decode("utf-8")


def _task_dict(t: GenTask) -> dict:
    return {
        "id": t.id, "token": t.token, "templateId": t.template_id, "engine": t.engine,
        "scope": t.scope, "resolution": t.resolution, "assetId": t.asset_id, "photoUrl": t.photo_url,
        "state": t.state, "finalFile": t.final_file, "mergedAt": t.merged_at,
        "mergeError": t.merge_error or "", "mergeClaimedAt": t.merge_claimed_at,
        "createdAt": t.created_at, "updatedAt": t.updated_at,
        "segments": [
            {"index": s.seg_index, "providerTaskId": s.provider_task_id, "status": s.status,
             "videoUrl": s.video_url or "", "usage": s.usage, "error": s.error or "",
             "errorCode": s.error_code or "", "startSec": float(s.start_sec or 0),
             "durationSec": float(s.duration_sec or 0)}
            for s in t.segments
        ],
    }


async def create_task(session, data) -> dict:
    """创建任务 + 段。任务 id 重复（同 requestId 重放）时直接返回已存在的。"""
    existing = await session.get(GenTask, data.id)
    if existing:
        return _task_dict(existing)
    task = GenTask(
        id=data.id, token=data.token, template_id=data.templateId, engine=data.engine,
        scope=data.scope, resolution=data.resolution, asset_id=data.assetId,
        photo_url=data.photoUrl, state="queued", created_at=now_ms(), updated_at=now_ms(),
        segments=[
            GenTaskSegment(
                task_id=data.id, seg_index=s.index, provider_task_id=s.providerTaskId,
                start_sec=s.startSec, duration_sec=s.durationSec, status=s.status,
                updated_at=now_ms(),
            ) for s in data.segments
        ],
    )
    session.add(task)
    await session.flush()
    return _task_dict(task)


async def get_task(session, task_id: str) -> dict | None:
    res = await session.execute(select(GenTask).where(GenTask.id == task_id))
    t = res.scalar_one_or_none()
    return _task_dict(t) if t else None


async def patch_task(session, task_id: str, data) -> dict | None:
    fields = {}
    if data.state is not None: fields["state"] = data.state
    if data.assetId is not None: fields["asset_id"] = data.assetId
    if data.photoUrl is not None: fields["photo_url"] = data.photoUrl
    if data.mergeError is not None: fields["merge_error"] = data.mergeError
    if data.clearMergeError: fields["merge_error"] = ""
    if not fields:
        return await get_task(session, task_id)
    fields["updated_at"] = now_ms()
    await session.execute(update(GenTask).where(GenTask.id == task_id).values(**fields))
    return await get_task(session, task_id)


async def update_segments(session, task_id: str, patches: list) -> bool:
    """按段序号批量更新状态。任务不存在返回 False。"""
    res = await session.execute(select(GenTask.id).where(GenTask.id == task_id))
    if not res.scalar_one_or_none():
        return False
    for p in patches:
        values = {"updated_at": now_ms()}
        if p.status is not None: values["status"] = p.status
        if p.videoUrl is not None: values["video_url"] = p.videoUrl
        if p.usage is not None: values["usage"] = p.usage
        if p.error is not None: values["error"] = (p.error or "")[:1000]
        if p.errorCode is not None: values["error_code"] = (p.errorCode or "")[:60]
        await session.execute(
            update(GenTaskSegment)
            .where(GenTaskSegment.task_id == task_id, GenTaskSegment.seg_index == p.index)
            .values(**values)
        )
    await session.execute(update(GenTask).where(GenTask.id == task_id).values(updated_at=now_ms()))
    return True


async def claim_merge(session, task_id: str) -> bool:
    """原子抢拼接锁：仅 queued/running/merging 状态、无人认领或锁超时（实例崩溃残留）才成功。

    失败/成功任务不会被重试：state 守卫挡住，避免 failed 任务被后台循环无限重拼。
    """
    now = now_ms()
    res = await session.execute(
        update(GenTask)
        .where(
            GenTask.id == task_id,
            GenTask.state.in_(ACTIVE_STATES),
            (GenTask.merge_claimed_at.is_(None))
            | (GenTask.merge_claimed_at < now - MERGE_CLAIM_TIMEOUT_MS),
            GenTask.final_file == "",
        )
        .values(merge_claimed_at=now, state="merging", updated_at=now)
    )
    return bool(res.rowcount)


async def finish_merge(session, task_id: str, final_file: str) -> bool:
    now = now_ms()
    res = await session.execute(
        update(GenTask)
        .where(GenTask.id == task_id)
        .values(final_file=final_file, merged_at=now, state="succeeded",
                merge_claimed_at=None, merge_error="", updated_at=now)
    )
    return bool(res.rowcount)


async def fail_merge(session, task_id: str, error: str) -> bool:
    now = now_ms()
    res = await session.execute(
        update(GenTask)
        .where(GenTask.id == task_id)
        .values(state="failed", merge_error=(error or "")[:4000], merge_claimed_at=None, updated_at=now)
    )
    return bool(res.rowcount)


async def list_active_tasks(session, max_age_sec: int = 7200, limit: int = 200) -> list[dict]:
    """后台推进器用：未完成且在时间窗内的任务（复用 Node 侧原 2 小时策略）。"""
    cutoff = now_ms() - max_age_sec * 1000
    res = await session.execute(
        select(GenTask)
        .where(GenTask.state.in_(ACTIVE_STATES), GenTask.final_file == "", GenTask.created_at >= cutoff)
        .order_by(GenTask.created_at)
        .limit(limit)
    )
    return [_task_dict(t) for t in res.scalars().unique().all()]


async def get_or_create_video_asset(session, src_url: str, asset_uri: str,
                                    asset_id: str = "", asset_type: str = "Video") -> dict:
    """幂等登记：已存在返回库内值（并发下后写覆盖被唯一键挡住），否则插入。

    登记成功后顺带把原始 assetId 回写到 template_segments（按 remote_url 匹配的分段行），
    Node 侧无需额外调用即可让段行带上素材 ID。
    """
    res = await session.execute(select(VideoAsset).where(VideoAsset.src_url == src_url))
    hit = res.scalar_one_or_none()
    if hit:
        return {"assetUri": hit.asset_uri, "assetId": hit.asset_id}
    if not asset_id:  # 从 asset://asset-xxx 里提取原始 ID 冗余存储
        asset_id = asset_uri.removeprefix("asset://")
    try:
        session.add(VideoAsset(src_url=src_url, asset_uri=asset_uri,
                               asset_id=asset_id, asset_type=asset_type, created_at=now_ms()))
        await session.flush()
    except IntegrityError:
        # 并发插入撞唯一键：本端点事务内只有这一条插入，整体回滚后读对方写入的值
        await session.rollback()
        res = await session.execute(select(VideoAsset).where(VideoAsset.src_url == src_url))
        hit = res.scalar_one_or_none()
        if hit:
            return {"assetUri": hit.asset_uri, "assetId": hit.asset_id}
        raise
    if asset_id:
        await session.execute(
            update(TemplateSegment).where(TemplateSegment.remote_url == src_url).values(asset_id=asset_id)
        )
    return {"assetUri": asset_uri, "assetId": asset_id}


async def set_template_asset(session, template_id: str, asset_id: str) -> bool:
    """回填模板全片视频的素材库 assetId（backfill 用）。"""
    res = await session.execute(
        update(Template).where(Template.id == template_id).values(asset_id=asset_id)
    )
    return bool(res.rowcount)


# ---------------- 模板同步（demo-templates.json → DB，幂等） ----------------

def _tpl_row(t: dict) -> dict:
    c = clean
    return {
        "id": t["id"], "title": c(t.get("title", "")), "category": c(t.get("category", "")),
        "likes": int(t.get("likes") or 0), "duration": int(t.get("duration") or 0),
        "cover": c(t.get("cover", "")), "video": c(t.get("video", "")),
        "author": c(t.get("author", "")), "platform": c(t.get("platform", "")),
        "source_url": c(t.get("sourceUrl", "")), "target_description": c(t.get("targetDescription", "")),
        "original_caption": c(t.get("originalCaption", "")), "gender": c(t.get("gender", "unknown")),
        "framing": c(t.get("framing", "")), "motion": c(t.get("motion", "")),
        "is_demo": bool(t.get("isDemo")), "is_test": bool(t.get("isTest")),
        "available": bool(t.get("available", True)), "multiple": bool(t.get("multiple")),
        "added_at": t.get("addedAt"), "status": c(t.get("status", "online")),
    }


async def sync_templates(session, items: list[dict]) -> dict:
    """整表 upsert：按主键合并，段全删全插（每天原子替换语义）。返回统计。

    段行重建时按 remote_url 从 video_assets 恢复 asset_id，素材登记不因同步丢失；
    模板行的 asset_id 不在 _tpl_row 里，upsert 不触碰，天然保留。
    """
    seg_asset = {}
    remote_urls = [clean(s.get("remote", "")) for t in items for s in (t.get("segments") or []) if s.get("remote")]
    if remote_urls:
        res = await session.execute(
            select(VideoAsset.src_url, VideoAsset.asset_id).where(VideoAsset.src_url.in_(remote_urls))
        )
        seg_asset = {r.src_url: r.asset_id for r in res if r.asset_id}
    seen = set()
    for t in items:
        row = _tpl_row(t)
        seen.add(row["id"])
        existing = await session.get(Template, row["id"])
        if existing:
            for k, v in row.items():
                setattr(existing, k, v)
            existing.segments.clear()
        else:
            session.add(Template(**row, segments=[]))
        await session.flush()
        for s in t.get("segments") or []:
            rurl = clean(s.get("remote", ""))
            session.add(TemplateSegment(
                template_id=row["id"], seg_index=int(s.get("index", 1)),
                start_sec=float(s.get("start", 0)), duration_sec=float(s.get("duration", 0)),
                local_url=clean(s.get("url", "")), remote_url=rurl,
                asset_id=seg_asset.get(rurl, ""),
            ))
    # JSON 里已消失且带 addedAt 的（自动采集模板）→ 软下线；人工模板（无 addedAt）不动
    res = await session.execute(select(Template).where(~Template.id.in_(seen) if seen else True))
    offlined = 0
    for row in res.scalars():
        if row.added_at is not None and row.status == "online":
            row.status = "offline"
            offlined += 1
    return {"templates": len(seen), "offlined": offlined}


async def count_tasks(session) -> int:
    from sqlalchemy import func as sa_func
    res = await session.execute(select(sa_func.count(GenTask.id)))
    return int(res.scalar() or 0)
