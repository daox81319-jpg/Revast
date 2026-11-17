import asyncio
from sqlalchemy import text
from database import engine

async def clean():
    async with engine.begin() as c:
        await c.execute(text("SET FOREIGN_KEY_CHECKS=0"))
        await c.execute(text("DELETE FROM gen_task_segments WHERE task_id='integtest'"))
        await c.execute(text("DELETE FROM gen_tasks WHERE id='integtest'"))
        await c.execute(text("DELETE FROM video_assets WHERE src_url='http://test/seg-integ.mp4'"))
        await c.execute(text("SET FOREIGN_KEY_CHECKS=1"))
    async with engine.connect() as c:
        n = (await c.execute(text("SELECT COUNT(*) FROM gen_tasks"))).scalar()
    await engine.dispose()
    print(f"cleaned, gen_tasks 剩余={n}")

asyncio.run(clean())
