# lanewise (Python)

```python
from lanewise import Lanewise, NotFoundError

client = Lanewise()  # LANEWISE_KEY, and LANEWISE_BASE_URL for your Lanewise API

page = client.shipments.list_shipments(limit=5)
for s in page["items"]:
    print(s["number"], s["status"])

rates = client.shipments.shipment_rates(shipment_id)
quote = min(rates["quotes"], key=lambda q: float(q["amount"]))
shipment = client.shipments.buy_label(
    shipment_id,
    carrier=quote["carrier"],
    carrier_account_id=quote["carrier_account_id"],
    service_code=quote["service_code"],
)  # an Idempotency-Key is added for you
open("label.pdf", "wb").write(client.shipments.download_label(shipment_id))

try:
    client.shipments.get_shipment("missing")
except NotFoundError as err:
    print(err.code, err.message, err.request_id)
```

- **Organization:** every area of the API is an attribute of the client, such as `client.shipments`, `client.fleet`, `client.crm` and `client.routes`. Every endpoint is a method on that attribute.
- **Arguments:** path parameters are positional. Body fields and query parameters are keyword arguments. Names that are Python keywords get a trailing underscore, for example `from_`.
- **Responses:** JSON comes back as dicts, file downloads as `bytes`, and `204` as `None`.
- **Webhooks:** `lanewise.webhooks.construct_event(raw_body, signature_header, secret)` checks the signature and returns the event.
