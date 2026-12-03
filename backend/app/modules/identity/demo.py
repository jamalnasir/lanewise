"""The demo workspace (Bayline Freight Co.): one sign-in account per role.

The seed script (app.scripts.seed) creates them. Where demo sign-in is on (DEMO_LOGIN_ENABLED,
default: local development only), the sign-in page shows a button per account that signs in
without the password.
"""

import uuid

from app.core.config import get_settings
from app.modules.identity.models import Role

DEMO_TENANT_ID = uuid.UUID("00000000-0000-4000-8000-000000000001")
DEMO_COMPANY = "Bayline Freight Co."
DEMO_PASSWORD = "lanewise-demo-2026"
# email, name, role: one per role, in the order the sign-in page lists them
DEMO_ACCOUNTS: list[tuple[str, str, Role]] = [
    ("demo@bayline.example.com", "Sarah Lin", Role.OWNER),
    ("admin@bayline.example.com", "Priya Raman", Role.ADMIN),
    ("ops@bayline.example.com", "Marcus Webb", Role.OPERATIONS_MANAGER),
    ("dispatch@bayline.example.com", "Omar Siddiqui", Role.DISPATCHER),
    ("success@bayline.example.com", "Elena Ruiz", Role.CUSTOMER_SUCCESS),
    ("viewer@bayline.example.com", "Hana Kim", Role.VIEWER),
]
DEMO_EMAILS = {email for email, _, _ in DEMO_ACCOUNTS}
# Customer portal (read-only, one customer each): email, name, the demo customer it belongs to.
# Same password; the portal sign-in page shows a button per account where demo sign-in is on.
DEMO_PORTAL_ACCOUNTS: list[tuple[str, str, str]] = [
    ("dana@northgate.example", "Dana Ruiz", "Northgate Supply"),
    ("ops@bluewater.example", "Tom Becker", "Bluewater Distribution"),
    ("laura@harborline.example", "Laura Bennett", "Harborline Retail"),
]
DEMO_PORTAL_EMAILS = {email for email, _, _ in DEMO_PORTAL_ACCOUNTS}
# The seeded WooCommerce store (Bluewater Distribution). Where demo sign-in is on, this address
# is answered by a built-in stand-in (orders.channels.DemoStoreClient) instead of the internet:
# it accepts tracking numbers and stock levels and has no new orders.
DEMO_STORE_ADDRESS = "https://shop.bluewater.example"


def demo_login_enabled() -> bool:
    s = get_settings()
    return s.demo_login_enabled if s.demo_login_enabled is not None else s.is_local
