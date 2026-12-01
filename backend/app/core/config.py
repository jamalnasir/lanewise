from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", "../.env"), extra="ignore")

    app_env: str = "local"
    app_name: str = "Lanewise API"
    database_url: str = "postgresql+asyncpg://logistics:logistics@localhost:5432/logistics"
    redis_url: str = "redis://localhost:6379/0"
    kafka_bootstrap_servers: str = "localhost:19092"
    jwt_secret: str = "change-me-local-only"
    cors_origins: str = "http://localhost:3000"
    carrier_timeout_seconds: float = 4.0

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
