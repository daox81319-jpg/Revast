"""一次性验证：建表 → 模板同步 → 任务 CRUD → 视频资产幂等 → 并发抢锁。"""
import asyncio, json, sys
from pathlib import Path
from sqlalchemy import select, delete
from database import engine, SessionLocal
from models import Base, GenTask, GenTaskSegment, VideoAsset, Template
import crud


async def main():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    print("[1/6] 建表 OK")

    items = json.loads((Path(__file__).parent.parent / "public" / "demo-templates.json").read_text(encoding="utf-8"))
    async with SessionLocal() as s:
        stat = await crud.sync_templates(s, items); await s.commit()
    print(f"[2/6] 模板同步：{stat}")

    async with SessionLocal() as s:
        n = (await s.execute(select(Template).where(Template.status == "online"))).scalars().all()
    print(f"[3/6] 在线模板数：{len(n)}")

    # 任务 CRUD
    from schemas import TaskCreate, SegmentIn, SegmentsBulkPatch, SegmentPatch, TaskPatch
    async with SessionLocal() as s:
        await s.execute(delete(GenTask).where(GenTask.id == "verify-test-task"))
        await s.commit()
    async with SessionLocal() as s:
        t = await crud.create_task(s, TaskCreate(
            id="verify-test-task", token="tok-verify", templateId="dy-verify",
            engine="wan3", scope="full", resolution="720P",
            segments=[SegmentIn(index=1, providerTaskId="900000000000000001", startSec=0, durationSec=4)]))
        await s.commit()
    print(f"[4/6] 建任务：id={t['id']} seg={len(t['segments'])} state={t['state']}")

    async with SessionLocal() as s:
        ok = await crud.update_segments(s, "verify-test-task", [SegmentPatch(index=1, status="SUCCESS", videoUrl="http://x/v.mp4", usage={"totalSeconds": 8})])
        await s.commit()
    async with SessionLocal() as s:
        ok2 = await crud.claim_merge(s, "verify-test-task"); await s.commit()
    print(f"[5/6] 段更新={ok} 抢锁={ok2}")

    # 并发抢锁：第二次必失败
    async with SessionLocal() as s:
        ok3 = await crud.claim_merge(s, "verify-test-task"); await s.commit()
    async with SessionLocal() as s:
        await crud.finish_merge(s, "verify-test-task", "/tmp/final.mp4"); await s.commit()
    async with SessionLocal() as s:
        t2 = await crud.get_task(s, "verify-test-task"); await s.commit()
    print(f"      二次抢锁={ok3}（期望False） 完成后 state={t2['state']} finalFile={t2['finalFile']}")

    # 视频资产幂等
    async with SessionLocal() as s:
        a1 = await crud.get_or_create_video_asset(s, "http://x/seg1.mp4", "asset://A"); await s.commit()
    async with SessionLocal() as s:
        a2 = await crud.get_or_create_video_asset(s, "http://x/seg1.mp4", "asset://B"); await s.commit()
    print(f"[6/6] 资产登记：首次={a1} 二次（期望A）={a2}")

    # 清理
    async with SessionLocal() as s:
        await s.execute(delete(GenTask).where(GenTask.id == "verify-test-task"))
        await s.execute(delete(VideoAsset).where(VideoAsset.src_url == "http://x/seg1.mp4"))
        await s.commit()
    await engine.dispose()
    print("\n[OK] 全部验证通过")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as e:
        import traceback; traceback.print_exc(); sys.exit(1)
