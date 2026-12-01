"""The inbox's Send: email a customer's contact."""

from httpx import AsyncClient

from app.core.email import get_dev_mailbox


async def test_email_goes_to_the_primary_contact(client: AsyncClient):
    c = (
        await client.post(
            "/v1/customers",
            json={
                "name": "Harbor Goods",
                "contacts": [
                    {"name": "No Email", "is_primary": False},
                    {"name": "Laura Bennett", "email": "laura@harbor.example", "is_primary": True},
                ],
            },
        )
    ).json()
    resp = await client.post(f"/v1/customers/{c['id']}/email", json={"body": "Arriving at 3 PM."})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"to": "laura@harbor.example", "name": "Laura Bennett"}
    mail = get_dev_mailbox().messages[0]
    assert mail.to == "laura@harbor.example" and mail.text == "Arriving at 3 PM."
    assert mail.subject == "Update from Company A"

    no_email = next(x for x in c["contacts"] if x["name"] == "No Email")
    resp = await client.post(
        f"/v1/customers/{c['id']}/email", json={"contact_id": no_email["id"], "body": "Hi"}
    )
    assert resp.status_code == 400 and "no email" in resp.json()["error"]["message"]
