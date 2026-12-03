"""Product export (CSV and Excel): the page's filters, read-only stock columns, kit parts, no
formulas, and a file that imports again without touching stock."""

import base64
import csv
import io

from httpx import AsyncClient
from openpyxl import load_workbook

from tests.test_inbox import _customer
from tests.test_warehouse import get, product, receive, warehouse


async def _setup(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    mug = await product(client, customer_id, sku="MUG-1", barcode="0012345678905")
    plate = await product(client, customer_id, sku="PLT-1")
    formula = await product(client, customer_id, sku="EVIL-1", name="=HYPERLINK(1)")
    await receive(client, mug["id"], w["bins"]["A-01-01"], 12)
    await receive(client, plate["id"], w["bins"]["A-01-02"], 5)
    kit = await product(client, customer_id, sku="SET-1", name="Mug and plate")
    await client.put(
        f"/v1/products/{kit['id']}/components",
        json={"components": [{"product_id": mug["id"]}, {"product_id": plate["id"]}]},
    )
    other = await _customer(client)
    await product(client, other["id"], sku="THEIRS")
    return w, mug, formula


async def test_csv_export_with_filters(client: AsyncClient, customer_id: str):
    await _setup(client, customer_id)
    r = await client.get("/v1/products/export", params={"customer_id": customer_id})
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith("text/csv")
    assert "lanewise-products.csv" in r.headers["content-disposition"]
    rows = list(csv.DictReader(io.StringIO(r.text)))
    by = {x["SKU"]: x for x in rows}
    assert sorted(by) == ["EVIL-1", "MUG-1", "PLT-1", "SET-1"]  # not the other customer's
    assert by["MUG-1"]["Barcode"] == "0012345678905"
    assert (by["MUG-1"]["On hand (read-only)"], by["MUG-1"]["Bins (read-only)"]) == (
        "12",
        "OAK/A-01-01 × 12",
    )
    assert by["SET-1"]["Kit parts (read-only)"] == "1 × MUG-1 + 1 × PLT-1"
    assert by["SET-1"]["Available (read-only)"] == "5"
    assert by["EVIL-1"]["Product name"] == "'=HYPERLINK(1)"  # never a formula

    searched = await client.get("/v1/products/export", params={"q": "plt"})
    assert [x["SKU"] for x in csv.DictReader(io.StringIO(searched.text))] == ["PLT-1"]
    audit = (await client.get("/v1/audit")).text
    assert "Exported products" in audit


async def test_excel_export_imports_again_without_touching_stock(
    client: AsyncClient, customer_id: str
):
    w, mug, formula = await _setup(client, customer_id)
    r = await client.get(
        "/v1/products/export", params={"customer_id": customer_id, "format": "xlsx"}
    )
    assert r.status_code == 200, r.text
    assert "spreadsheetml" in r.headers["content-type"]
    ws = load_workbook(io.BytesIO(r.content)).active
    header = [c.value for c in ws[1]]
    assert header[:3] == ["SKU", "Product name", "Customer"]
    values = {row[0]: row for row in ws.iter_rows(min_row=2, values_only=True)}
    assert values["MUG-1"][3] == "0012345678905"  # text keeps its zeros
    assert values["MUG-1"][header.index("On hand (read-only)")] == 12  # a number
    evil = ws.cell(row=[r[0] for r in ws.iter_rows(values_only=True)].index("EVIL-1") + 1, column=2)
    assert (evil.value, evil.data_type) == ("=HYPERLINK(1)", "s")  # text, not a formula

    # Edit a name in the file, then import it again.
    for row in ws.iter_rows(min_row=2):
        if row[0].value == "MUG-1":
            row[1].value = "Ceramic mug (new name)"
    buf = io.BytesIO()
    ws.parent.save(buf)
    data = base64.b64encode(buf.getvalue()).decode()
    preview = (
        await client.post(
            "/v1/products/import/preview",
            json={"data_base64": data, "customer_id": customer_id, "warehouse_id": w["id"]},
        )
    ).json()
    mapping = {c["column"]: c["target"] for c in preview["columns"]}
    assert all(mapping[c] == "skip" for c in header if c.endswith("(read-only)"))
    assert mapping["Customer"] == "customer"
    assert (preview["new"], preview["updated"], preview["needs_fix"]) == (0, 4, 0)
    out = (
        await client.post(
            "/v1/products/import",
            json={
                "data_base64": data,
                "customer_id": customer_id,
                "warehouse_id": w["id"],
                "mapping": mapping,
            },
        )
    ).json()
    assert (out["created"], out["updated"], out["units"], out["stock_ignored"]) == (0, 4, 0, [])
    after = await get(client, mug["id"])
    assert (after["name"], after["on_hand"]) == ("Ceramic mug (new name)", 12)
    assert (await get(client, formula["id"]))["name"] == "=HYPERLINK(1)"  # unchanged


async def test_csv_export_imports_back_unchanged(client: AsyncClient, customer_id: str):
    _, _, formula = await _setup(client, customer_id)
    text = (await client.get("/v1/products/export", params={"customer_id": customer_id})).text
    data = base64.b64encode(text.encode()).decode()
    preview = (
        await client.post(
            "/v1/products/import/preview", json={"data_base64": data, "customer_id": customer_id}
        )
    ).json()
    mapping = {c["column"]: c["target"] for c in preview["columns"]}
    out = await client.post(
        "/v1/products/import",
        json={"data_base64": data, "customer_id": customer_id, "mapping": mapping},
    )
    assert out.status_code == 200, out.text
    assert (await get(client, formula["id"]))["name"] == "=HYPERLINK(1)"
