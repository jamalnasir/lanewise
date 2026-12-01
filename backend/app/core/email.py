"""Outgoing email.

MAIL_HOST set   -> SMTP (MailCatch locally on 127.0.0.1:1025; Amazon SES SMTP in AWS).
MAIL_HOST empty -> kept in memory only (tests).

Local/test environments also keep a copy in an in-memory mailbox (served at /v1/dev/mailbox),
so tests and the dev UI can read emails without an SMTP server.
"""

import asyncio
import html
import logging
import smtplib
import ssl
from collections import deque
from dataclasses import dataclass, field
from datetime import UTC, datetime
from email.message import EmailMessage as MimeMessage
from email.utils import formataddr, make_msgid, parseaddr
from typing import Protocol

from app.core.config import get_settings

log = logging.getLogger("email")


@dataclass(frozen=True)
class EmailMessage:
    to: str
    subject: str
    text: str
    link: str | None = None
    action_label: str = "Open Lanewise"
    # Customer emails go out under the company's name and replies reach its own inbox.
    from_name: str = ""
    reply_to: str = ""
    # (filename, content, MIME type), e.g. a return label PDF
    attachments: tuple[tuple[str, bytes, str], ...] = ()
    sent_at: datetime = field(default_factory=lambda: datetime.now(UTC))


class EmailSender(Protocol):
    async def send(self, message: EmailMessage) -> None: ...


# ---------------------------------------------------------------- rendering


def render_html(message: EmailMessage) -> str:
    """Simple, client-safe HTML: one column, inline styles, a single button."""
    paragraphs = [p for p in message.text.split("\n\n") if p.strip() and p.strip() != message.link]
    body = "".join(
        f'<p style="margin:0 0 16px;font-size:15px;line-height:1.55;color:#34343c">'
        f"{html.escape(p).replace(chr(10), '<br>')}</p>"
        for p in paragraphs
    )
    button = ""
    if message.link:
        link = html.escape(message.link, quote=True)
        button = (
            f'<p style="margin:24px 0"><a href="{link}" style="display:inline-block;'
            "background:#5b3cf2;color:#ffffff;text-decoration:none;font-weight:600;"
            f'font-size:15px;padding:12px 22px;border-radius:12px">'
            f"{html.escape(message.action_label)}</a></p>"
            f'<p style="margin:0;font-size:12.5px;color:#6c6c76">Or paste this link into your '
            f'browser:<br><a href="{link}" style="color:#5b3cf2;word-break:break-all">'
            f"{link}</a></p>"
        )
    return f"""<!doctype html><html><body style="margin:0;background:#ececef;padding:32px 12px;
font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0"
 style="max-width:560px;background:#ffffff;border-radius:20px;padding:36px">
<tr><td>
<p style="margin:0 0 28px;font-size:18px;font-weight:700;color:#0e0e12;letter-spacing:-0.02em">
<span style="display:inline-block;width:10px;height:10px;border-radius:5px;background:#d4f56b;
margin-right:8px"></span>lanewise</p>
<h1 style="margin:0 0 18px;font-size:22px;font-weight:600;color:#0e0e12;letter-spacing:-0.01em">
{html.escape(message.subject)}</h1>
{body}{button}
</td></tr></table>
<p style="margin:18px 0 0;font-size:12px;color:#a0a0aa">Sent by Lanewise</p>
</td></tr></table></body></html>"""


# ---------------------------------------------------------------- senders


class MailboxSender:
    """Stores the last 100 messages in memory (tests, /v1/dev/mailbox)."""

    def __init__(self) -> None:
        self.messages: deque[EmailMessage] = deque(maxlen=100)

    async def send(self, message: EmailMessage) -> None:
        self.messages.appendleft(message)
        log.info("email to=%s subject=%r link=%s", message.to, message.subject, message.link)


class SmtpSender:
    """Sends through an SMTP server. Locally that's MailCatch; MAIL_USERNAME picks its inbox."""

    def __init__(self, mailbox: MailboxSender | None = None) -> None:
        self._mailbox = mailbox

    def _send_sync(self, mime: MimeMessage) -> None:
        s = get_settings()
        mode = (s.mail_encryption or "null").lower()
        if mode == "ssl":
            server: smtplib.SMTP = smtplib.SMTP_SSL(
                s.mail_host, s.mail_port, timeout=10, context=ssl.create_default_context()
            )
        else:
            server = smtplib.SMTP(s.mail_host, s.mail_port, timeout=10)
        with server:
            server.ehlo()
            if mode == "tls":
                server.starttls(context=ssl.create_default_context())
                server.ehlo()
            if s.mail_username and server.has_extn("auth"):
                server.login(s.mail_username, s.mail_password)
            server.send_message(mime)

    async def send(self, message: EmailMessage) -> None:
        s = get_settings()
        mime = MimeMessage()
        if message.from_name:
            _, address = parseaddr(s.mail_from)
            mime["From"] = formataddr((message.from_name, address or s.mail_from))
        else:
            mime["From"] = s.mail_from
        if message.reply_to:
            mime["Reply-To"] = message.reply_to
        mime["To"] = message.to
        mime["Subject"] = message.subject
        mime["Message-ID"] = make_msgid(domain="lanewise.app")
        mime.set_content(message.text)
        mime.add_alternative(render_html(message), subtype="html")
        for filename, content, content_type in message.attachments:
            maintype, _, subtype = content_type.partition("/")
            mime.add_attachment(
                content, maintype=maintype, subtype=subtype or "octet-stream", filename=filename
            )
        if self._mailbox is not None:
            await self._mailbox.send(message)
        try:
            await asyncio.to_thread(self._send_sync, mime)
        except (OSError, smtplib.SMTPException):
            # Never fail the user's request because email is down; the event is logged and
            # the person can ask for the email again (resend invite, request a new reset).
            log.exception("email delivery failed to=%s subject=%r", message.to, message.subject)


_mailbox = MailboxSender()


def get_email_sender() -> EmailSender:
    s = get_settings()
    if s.mail_host:
        return SmtpSender(mailbox=_mailbox if s.is_local else None)
    return _mailbox


def get_dev_mailbox() -> MailboxSender:
    return _mailbox
