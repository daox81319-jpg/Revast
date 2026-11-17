"""数据服务配置：从环境变量 / .env 读取（pydantic-settings）。"""
from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # ---- MySQL 连接（Docker 容器内部网络 / 火山引擎 RDS）----
    db_host: str = "mysql-ac6f3ce861e2-public.rds.volces.com"
    db_port: int = 3306
    db_user: str = "aiajtestadmin"
    db_password: str = "Aiajtest001"
    db_name: str = "revast_db"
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

    @property
    def db_url(self) -> str:
        return (
            f"{self.db_driver}://{self.db_user}:{self.db_password}"
            f"@{self.db_host}:{self.db_port}/{self.db_name}"
        )


@lru_cache
def get_settings() -> Settings:
    return Settings()
