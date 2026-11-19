"""SQLAlchemy 2.0 ORM 模型（Mapped / mapped_column 声明式）。

表结构总览：
- templates / template_segments   模板主数据（由 demo-templates.json 同步导入）
- gen_tasks / gen_task_segments   视频生成任务（核心运行时数据，原 data/tasks/*.json）
- video_assets                    视频资产登记缓存（原 data/video-assets.json）
"""
from datetime import datetime

from sqlalchemy import BigInteger, Boolean, DECIMAL, ForeignKey, Index, Integer, String, Text, JSON, func
from sqlalchemy.dialects.mysql import DATETIME
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    pass


def now_ms() -> int:
    import time
    return int(time.time() * 1000)


class Template(Base):
    __tablename__ = "templates"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)  # dy-<aweme_id>
    title: Mapped[str] = mapped_column(String(128), default="")
    category: Mapped[str] = mapped_column(String(32), default="", index=True)
    likes: Mapped[int] = mapped_column(BigInteger, default=0)
    duration: Mapped[int] = mapped_column(Integer, default=0)  # 秒
    cover: Mapped[str] = mapped_column(String(512), default="")
    video: Mapped[str] = mapped_column(String(512), default="")
    # 全片视频在 37ae 素材库的 assetId（asset-xxx）；空=未登记。由 backfill/懒注册回填，
    # sync_templates 按 JSON upsert 时不含该字段，不会被覆盖。
    asset_id: Mapped[str] = mapped_column(String(128), default="")
    author: Mapped[str] = mapped_column(String(128), default="")
    platform: Mapped[str] = mapped_column(String(32), default="")
    source_url: Mapped[str] = mapped_column(String(512), default="")
    target_description: Mapped[str] = mapped_column(String(255), default="")
    original_caption: Mapped[str] = mapped_column(String(512), default="")
    gender: Mapped[str] = mapped_column(String(16), default="unknown")
    framing: Mapped[str] = mapped_column(String(16), default="")
    motion: Mapped[str] = mapped_column(String(16), default="")
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)
    is_test: Mapped[bool] = mapped_column(Boolean, default=False)
    available: Mapped[bool] = mapped_column(Boolean, default=True)
    multiple: Mapped[bool] = mapped_column(Boolean, default=False)
    added_at: Mapped[int | None] = mapped_column(BigInteger, nullable=True)  # 无=人工模板，不自动下线
    status: Mapped[str] = mapped_column(String(16), default="online", index=True)
    created_at: Mapped[datetime] = mapped_column(DATETIME(fsp=3), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DATETIME(fsp=3), server_default=func.now(), onupdate=func.now())

    segments: Mapped[list["TemplateSegment"]] = relationship(
        back_populates="template", cascade="all, delete-orphan", lazy="selectin",
        order_by="TemplateSegment.seg_index",
    )

    __table_args__ = (Index("idx_tpl_status_cat", "status", "category"),)


class TemplateSegment(Base):
    __tablename__ = "template_segments"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    template_id: Mapped[str] = mapped_column(String(64), ForeignKey("templates.id", ondelete="CASCADE"))
    seg_index: Mapped[int] = mapped_column(Integer)
    start_sec: Mapped[float] = mapped_column(DECIMAL(10, 3), default=0)
    duration_sec: Mapped[float] = mapped_column(DECIMAL(10, 3), default=0)
    local_url: Mapped[str] = mapped_column(String(512), default="")
    remote_url: Mapped[str] = mapped_column(String(512), default="")
    # 该分段视频在 37ae 素材库的 assetId（seedance 引擎 reference_video 走 asset:// 引用）。
    # 懒注册/回填时写入；sync_templates 重建段行时按 remote_url 从 video_assets 恢复。
    asset_id: Mapped[str] = mapped_column(String(128), default="")

    template: Mapped["Template"] = relationship(back_populates="segments")

    __table_args__ = (Index("uq_tpl_seg", "template_id", "seg_index", unique=True),)


class GenTask(Base):
    """生成任务。id 规则：单段=providerId；多段="m"+首段 providerId（与原 JSON 落盘一致）。"""
    __tablename__ = "gen_tasks"

    id: Mapped[str] = mapped_column(String(40), primary_key=True)
    token: Mapped[str] = mapped_column(String(64))  # 查询/下载凭证
    template_id: Mapped[str] = mapped_column(String(64))  # 逻辑外键：模板可能被下线，不做物理 FK
    engine: Mapped[str] = mapped_column(String(16), default="")
    scope: Mapped[str] = mapped_column(String(16), default="full")
    resolution: Mapped[str] = mapped_column(String(16), default="")
    asset_id: Mapped[str] = mapped_column(String(128), default="")
    photo_url: Mapped[str] = mapped_column(String(512), default="")  # 图床地址（wan3 引擎）
    state: Mapped[str] = mapped_column(String(16), default="queued")  # queued/running/merging/succeeded/failed
    final_file: Mapped[str] = mapped_column(String(512), default="")
    merged_at: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    merge_error: Mapped[str] = mapped_column(Text, default="")
    # 并发抢锁：claim 拼接用，NULL=无人认领；超过 10 分钟视为崩溃残留可被他人接管
    merge_claimed_at: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    created_at: Mapped[int] = mapped_column(BigInteger, default=now_ms)
    updated_at: Mapped[int] = mapped_column(BigInteger, default=now_ms, onupdate=now_ms)

    segments: Mapped[list["GenTaskSegment"]] = relationship(
        back_populates="task", cascade="all, delete-orphan", lazy="selectin",
        order_by="GenTaskSegment.seg_index",
    )

    __table_args__ = (
        Index("idx_task_state_created", "state", "created_at"),  # 后台扫描未完成任务
        Index("idx_task_token", "token"),
    )


class GenTaskSegment(Base):
    __tablename__ = "gen_task_segments"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    task_id: Mapped[str] = mapped_column(String(40), ForeignKey("gen_tasks.id", ondelete="CASCADE"))
    seg_index: Mapped[int] = mapped_column(Integer)
    provider_task_id: Mapped[str] = mapped_column(String(64))  # 供应商任务号（18 位，超 Number 安全域，必须字符串）
    start_sec: Mapped[float] = mapped_column(DECIMAL(10, 3), default=0)   # 创建时从模板快照，便于直读
    duration_sec: Mapped[float] = mapped_column(DECIMAL(10, 3), default=0)
    status: Mapped[str] = mapped_column(String(24), default="QUEUED")  # 供应商状态机
    video_url: Mapped[str] = mapped_column(String(512), default="")
    usage: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # 供应商计费用量
    error: Mapped[str] = mapped_column(String(1024), default="")
    error_code: Mapped[str] = mapped_column(String(64), default="")
    updated_at: Mapped[int] = mapped_column(BigInteger, default=now_ms, onupdate=now_ms)

    task: Mapped["GenTask"] = relationship(back_populates="segments")

    __table_args__ = (
        Index("uq_task_seg", "task_id", "seg_index", unique=True),
        Index("idx_seg_provider", "provider_task_id"),
    )


class VideoAsset(Base):
    """素材库登记缓存：一个视频或一张图片对应一个 assetId。src_url 唯一，天然幂等。

    - asset_uri: asset://<assetId>，seedance 提交时直接引用
    - asset_id:  原始 assetId（asset-xxx），冗余存一份便于直读与模板/段行回填
    - asset_type: Image / Video
    """
    __tablename__ = "video_assets"

    src_url: Mapped[str] = mapped_column(String(512), primary_key=True)
    asset_uri: Mapped[str] = mapped_column(String(128))
    asset_id: Mapped[str] = mapped_column(String(128), default="")
    asset_type: Mapped[str] = mapped_column(String(16), default="Video")
    created_at: Mapped[int] = mapped_column(BigInteger, default=now_ms)
