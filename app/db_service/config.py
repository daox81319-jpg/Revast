"""数据服务配置：从环境变量 / .env 读取（pydantic-settings）。"""
from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", "../.env"), env_file_encoding="utf-8", extra="ignore")

    # ---- MySQL 连接（Docker 容器内部网络 / 火山引擎 RDS）----
    # 镜像内无 .env（.dockerignore 排除），这些默认值即容器实际连接参数，与生产库保持一致
    db_host: str = "mysql-ac6f3ce861e2-public.rds.volces.com"
    db_port: int = 3306
    db_user: str = "recastadmin"
    db_password: str = "Recastadmin001"
    db_name: str = "recast_db"
    db_driver: str = "mysql+asyncmy"
    db_echo: bool = False

    # ---- 连接池：30 常驻 + 60 溢出，支持高并发 ----
    db_pool_size: int = 30
    db_max_overflow: int = 60
    db_pool_recycle: int = 1800   # 30min 防止 RDS 断空闲连接
    db_pool_pre_ping: bool = True # 取连接前 ping，剔除失效连接
    db_pool_timeout: int = 10     # 取连接超时（秒）

    # ---- 服务 ----
    service_port: int = 8790
    internal_token: str = ""      # 可选：Node → Python 内部调用令牌（留空则只靠 127.0.0.1 绑定）
    templates_file: str = "../public/demo-templates.json"  # 模板 JSON 导入源

    # ---- TOS（用户照片转存：容器内来自 ENV，本地开发从 ../.env 读）----
    tos_access_key: str = ""
    tos_secret_key: str = ""
    tos_endpoint: str = "tos-cn-beijing.volces.com"
    tos_region: str = "cn-beijing"
    tos_bucket_name: str = ""
    tos_base_url: str = ""
    tos_pic_key: str = "recastpic"

    @property
    def db_url(self) -> str:
        return (
            f"{self.db_driver}://{self.db_user}:{self.db_password}"
            f"@{self.db_host}:{self.db_port}/{self.db_name}"
        )


@lru_cache
def get_settings() -> Settings:
    return Settings()
