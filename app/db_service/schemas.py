"""Pydantic v2 请求/响应模型（Node ↔ Python 内部 API 契约）。"""
from pydantic import BaseModel, Field


class SegmentIn(BaseModel):
    index: int
    providerTaskId: str
    startSec: float = 0
    durationSec: float = 0
    status: str = "QUEUED"


class TaskCreate(BaseModel):
    id: str = Field(min_length=1, max_length=40)
    token: str
    templateId: str
    engine: str = ""
    scope: str = "full"
    resolution: str = ""
    assetId: str = ""
    photoUrl: str = ""
    segments: list[SegmentIn]


class SegmentPatch(BaseModel):
    index: int
    status: str | None = None
    videoUrl: str | None = None
    usage: dict | None = None
    error: str | None = None
    errorCode: str | None = None


class SegmentsBulkPatch(BaseModel):
    segments: list[SegmentPatch]


class TaskPatch(BaseModel):
    state: str | None = None
    assetId: str | None = None
    photoUrl: str | None = None
    mergeError: str | None = None
    clearMergeError: bool = False


class MergeFinish(BaseModel):
    finalFile: str


class MergeFail(BaseModel):
    error: str


class VideoAssetIn(BaseModel):
    srcUrl: str
    assetUri: str
    assetId: str = ""   # 原始 asset-xxx；缺省时从 assetUri 剥前缀
    assetType: str = "Video"


class TaskOut(BaseModel):
    id: str
    token: str
    templateId: str
    engine: str
    scope: str
    resolution: str
    assetId: str
    photoUrl: str
    state: str
    finalFile: str
    mergedAt: int | None = None
    mergeError: str
    mergeClaimedAt: int | None = None
    createdAt: int
    updatedAt: int
    segments: list[dict]

    model_config = {"from_attributes": True}


class VideoAssetOut(BaseModel):
    srcUrl: str
    assetUri: str
    assetId: str = ""
