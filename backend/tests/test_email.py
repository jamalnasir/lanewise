import smtplib

from app.core import email as email_mod
from app.core.config import get_settings
from app.core.email import EmailMessage, SmtpSender, get_email_sender, render_html


class FakeSMTP:
    sent: list = []
    logins: list = []

    def __init__(self, host, port, timeout=None):
        self.host, self.port = host, port

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def ehlo(self):
        pass

    def has_extn(self, name):
        return name == "auth"

    def login(self, user, password):
        FakeSMTP.logins.append(user)

    def send_message(self, msg):
        FakeSMTP.sent.append(msg)


async def test_smtp_sender_sends_text_and_html_to_inbox(monkeypatch):
    monkeypatch.setenv("MAIL_HOST", "127.0.0.1")
    monkeypatch.setenv("MAIL_USERNAME", "lanewise")
    get_settings.cache_clear()
    FakeSMTP.sent, FakeSMTP.logins = [], []
    monkeypatch.setattr(email_mod.smtplib, "SMTP", FakeSMTP)

    sender = get_email_sender()
    assert isinstance(sender, SmtpSender)
    await sender.send(
        EmailMessage(
            to="ada@example.com", subject="Reset", text="Hi\n\nhttp://x/y", link="http://x/y"
        )
    )
    msg = FakeSMTP.sent[0]
    assert FakeSMTP.logins == ["lanewise"]  # MailCatch inbox
    assert msg["To"] == "ada@example.com"
    kinds = [part.get_content_type() for part in msg.iter_parts()]
    assert kinds == ["text/plain", "text/html"]


async def test_smtp_failure_does_not_break_the_request(monkeypatch):
    monkeypatch.setenv("MAIL_HOST", "127.0.0.1")
    get_settings.cache_clear()

    def boom(*a, **k):
        raise smtplib.SMTPConnectError(421, "down")

    monkeypatch.setattr(email_mod.smtplib, "SMTP", boom)
    await SmtpSender().send(EmailMessage(to="a@example.com", subject="s", text="t"))  # no raise


def test_html_is_escaped():
    out = render_html(
        EmailMessage(to="a@example.com", subject="<b>x</b>", text="<script>1</script>")
    )
    assert "<script>" not in out and "&lt;script&gt;" in out
