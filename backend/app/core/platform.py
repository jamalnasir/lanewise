"""Process-level fixes applied at startup, before any network connection is made."""

import logging
import os
import sys

log = logging.getLogger("platform")


def disable_device_keylog() -> None:
    """Some Windows antivirus products (e.g. AVG/Avast web shield) set SSLKEYLOGFILE to a device
    path such as \\\\.\\avgMonFltProxy\\... to inspect TLS. Python's ssl module then tries to
    write TLS keys there, and OpenSSL aborts the whole process ("no OPENSSL_Applink").
    Ignore such values for this process only. Production (Linux) is unaffected."""
    value = os.environ.get("SSLKEYLOGFILE", "")
    if sys.platform == "win32" and value.startswith("\\\\.\\"):
        os.environ.pop("SSLKEYLOGFILE")
        log.warning("Ignoring SSLKEYLOGFILE=%s (device path set by security software)", value)


def apply() -> None:
    disable_device_keylog()
