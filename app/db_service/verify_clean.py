import asyncio
from sqlalchemy import text
from database import engine

async def v():
    async with engine.connect() as c:
        r1 = (await c.execute(text("SELECT COUNT(*) FROM gen_tasks WHERE id='integtest'"))).scalar()
        r2 = (await c.execute(text("SELECT COUNT(*) FROM video_assets WHERE src_url='http://test/seg-integ.mp4'"))).scalar()
        r3 = (await c.execute(text("SELECT COUNT(*) FROM gen_tasks"))).scalar()
        r4 = (await c.execute(text("SELECT COUNT(*) FROM templates"))).scalar()
        r5 = (await c.execute(text("SHOW TABLES"))).fetchall()
    await engine.dispose()
    print(f"integtest 残留={r1}（期望0）  测试资产残留={r2}（期望0）")
    print(f"gen_tasks 总数={r3}  templates 总数={r4}")
    print(f"表清单: {[r[0] for r in r5]}")

asyncio.run(v())
