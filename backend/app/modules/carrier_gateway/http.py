"""HTTP plumbing shared by the carrier adapters."""

import ssl

# The operating system's trust store (not httpx's bundled one), so corporate networks with
# TLS-inspecting proxies work. Created once: building an SSL context is relatively slow.
_ssl_context: ssl.SSLContext | None = None


def system_ssl_context() -> ssl.SSLContext:
    global _ssl_context
    if _ssl_context is None:
        _ssl_context = ssl.create_default_context()
    return _ssl_context
