from decimal import Decimal
from functools import lru_cache

from pydantic import AliasChoices, Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_DEV_SECRET = "local-dev-only-secret-never-use-in-production"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", "../.env"), extra="ignore")

    app_env: str = "local"  # local | test | staging | production
    app_name: str = "Lanewise API"
    # Control database: identity, tenant registry, global indexes.
    database_url: str = "postgresql+asyncpg://logistics:logistics@localhost:5432/logistics"
    # One database per company. `{db}` is replaced with the company's database name.
    # Large customers can later get a dedicated cluster via the registry's `cluster` field.
    tenant_database_url: str = "postgresql+asyncpg://logistics:logistics@localhost:5432/{db}"
    # Shared rate-limit counters. Empty = in-process memory (single instance, tests).
    redis_url: str = ""
    kafka_bootstrap_servers: str = "localhost:19092"
    cors_origins: str = "http://localhost:3000"
    carrier_timeout_seconds: float = 8.0
    # Built-in test carriers (fake prices, "TEST LABEL" labels). Default: on in local/test only.
    test_carriers_enabled: bool | None = None
    # Labels and other files. Empty bucket = local folder (development).
    files_bucket: str = ""
    files_local_dir: str = "data/files"
    s3_endpoint_url: str = ""  # e.g. http://localhost:4566 for LocalStack
    # How often the worker refreshes tracking for shipments with a carrier label.
    tracking_poll_minutes: int = 30
    # How often the worker imports new orders from connected stores (every platform).
    shopify_sync_minutes: int = 10
    # Buyers can request a return on the public return page this many days after delivery.
    return_window_days: int = 30
    # Route plan costs: fuel per mile driven, and CO2 per mile (diesel box truck averages).
    fuel_cost_per_mile: float = 1.12
    co2_kg_per_mile: float = 1.37
    # One-click sign-in buttons for the demo accounts (one per role) on the sign-in page.
    # Default: on in local/test only. Never enable it where real data lives.
    demo_login_enabled: bool | None = None
    # Road routing engine for the maps (OSRM HTTP API, e.g. http://osrm:5000). Empty: maps fall
    # back to straight lines between stops.
    routing_url: str = ""

    # Auth
    jwt_secret: str = _DEV_SECRET
    jwt_issuer: str = "lanewise"
    jwt_audience: str = "lanewise-api"
    access_token_ttl_minutes: int = 15
    refresh_token_ttl_days: int = 30
    password_reset_ttl_minutes: int = 30
    invitation_ttl_days: int = 7
    web_base_url: str = "http://localhost:3000"  # used to build links in emails
    # 32 random bytes, base64url. Encrypts two-factor secrets and carrier credentials at rest.
    # Required outside local/test. Env ENCRYPTION_KEY (MFA_ENCRYPTION_KEY also accepted).
    # Generate with:
    #   python -c "import secrets,base64;print(base64.urlsafe_b64encode(secrets.token_bytes(32)).decode())"  # noqa: E501
    encryption_key: str = Field(
        default="", validation_alias=AliasChoices("ENCRYPTION_KEY", "MFA_ENCRYPTION_KEY")
    )
    # Outgoing email over SMTP. Empty MAIL_HOST keeps emails in memory (tests).
    # Locally: MailCatch on 127.0.0.1:1025; MAIL_USERNAME selects its inbox.
    mail_host: str = ""
    mail_port: int = 1025
    mail_username: str = ""
    mail_password: str = ""
    mail_encryption: str = "null"  # null | tls (STARTTLS) | ssl
    mail_from: str = "Lanewise <no-reply@lanewise.example.com>"

    # Lanewise billing. Companies prepay credit by card (Stripe Checkout); each label bought
    # takes LABEL_FEE from it and a voided label gets it back. Postage itself is billed by the
    # carrier to the company's own carrier account. LABEL_FEE=0 turns fees off.
    label_fee: Decimal = Decimal("0")

    # Requests per minute allowed for each API key (live and test keys).
    api_rate_limit: int = 120
    api_test_rate_limit: int = 60
    stripe_key: str = ""  # publishable key (pk_...)
    stripe_secret: str = ""  # secret key (sk_...); empty: adding credit is unavailable
    stripe_webhook_secret: str = ""  # whsec_..., from `stripe listen` locally
    stripe_currency: str = "usd"

    # Peers allowed to set X-Forwarded-For (web server, load balancer). Comma-separated.
    trusted_proxies: str = "127.0.0.1,::1"

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def trusted_proxy_list(self) -> list[str]:
        return [p.strip() for p in self.trusted_proxies.split(",") if p.strip()]

    @property
    def is_local(self) -> bool:
        return self.app_env in {"local", "test"}

    @model_validator(mode="after")
    def _require_real_secret_outside_local(self) -> "Settings":
        if not self.is_local and (self.jwt_secret == _DEV_SECRET or len(self.jwt_secret) < 32):
            raise ValueError("JWT_SECRET must be set to a random value of 32+ characters")
        if not self.is_local and not self.encryption_key:
            raise ValueError("ENCRYPTION_KEY must be set (32 random bytes, base64url)")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
