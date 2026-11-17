"""SQLAlchemy 2.0 异步引擎与会话工厂。

并发设计要点：
- 全局唯一 engine（进程内连接池共享，pool_size=30 + max_overflow=60）
- async_sessionmaker：每个请求一个独立 AsyncSession，绝不跨请求共享
- pool_pre_ping + pool_recycle：应对 RDS 空闲断连
"""
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from config import get_settings

settings = get_settings()

engine = create_async_engine(
    settings.db_url,
    echo=settings.db_echo,
    pool_size=settings.db_pool_size,
    max_overflow=settings.db_max_overflow,
    pool_recycle=settings.db_pool_recycle,
    pool_pre_ping=settings.db_pool_pre_ping,
    pool_timeout=settings.db_pool_timeout,
    # asyncmy 驱动的 MySQL 协议没有 prepared statement 复用问题，关掉即可
    connect_args={"autocommit": False},
)

SessionLocal = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False, autoflush=False)


async def get_session() -> AsyncSession:
    """FastAPI 依赖：每请求一会话，自动提交/回滚/关闭。"""
    async with SessionLocal() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise
