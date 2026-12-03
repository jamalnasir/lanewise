"""Product CSV and Excel import: suggested mapping, preview counts, products created and updated per
customer and SKU, opening stock into bins (only for products with no stock yet), and rows
that need a fix."""

import base64

from httpx import AsyncClient

from tests.test_inbox import _customer
from tests.test_warehouse import get, product, receive, warehouse


def b64(text: str) -> str:
    return base64.b64encode(text.encode()).decode()


CSV = (
    "Item Code,Product Name,UPC,Weight (lb),Qty,Bin,Reorder Point\n"
    "MUG-1,Ceramic mug,0012345678905,1.2,40,A-01-01,10\n"
    "TEE-M,T-shirt medium,,0.4,25,a-01-02,5\n"
    "CAP-1,Cap,,0.3,,,\n"
    "BAD-1,Bad bin,,1,5,Z-99-99,\n"
)


async def test_preview_suggests_columns_and_counts(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    r = await client.post(
        "/v1/products/import/preview",
        json={
            "data_base64": b64(CSV),
            "customer_id": customer_id,
            "warehouse_id": w["id"],
        },
    )
    assert r.status_code == 200, r.text
    p = r.json()
    assert {c["column"]: c["target"] for c in p["columns"]} == {
        "Item Code": "sku",
        "Product Name": "name",
        "UPC": "barcode",
        "Weight (lb)": "weight_lb",
        "Qty": "quantity",
        "Bin": "bin",
        "Reorder Point": "low_stock_at",
    }
    assert (p["rows"], p["new"], p["updated"], p["needs_fix"]) == (4, 3, 0, 1)
    assert (p["stocked"], p["units"]) == (2, 65)
    assert p["problems"] == ["Row 4: No bin Z-99-99 in OAK: add it, or create missing bins"]

    # Without a warehouse, rows with a quantity can't be stocked.
    r = await client.post(
        "/v1/products/import/preview", json={"data_base64": b64(CSV), "customer_id": customer_id}
    )
    assert r.json()["needs_fix"] == 3
    assert "Pick the warehouse" in r.json()["problems"][0]


async def test_import_creates_stocks_and_is_safe_to_repeat(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    existing = await product(client, customer_id, sku="CAP-1", low_stock_at=0)
    mapping = {
        "Item Code": "sku",
        "Product Name": "name",
        "UPC": "barcode",
        "Weight (lb)": "weight_lb",
        "Qty": "quantity",
        "Bin": "bin",
        "Reorder Point": "low_stock_at",
    }
    body = {
        "filename": "opening.csv",
        "data_base64": b64(CSV),
        "customer_id": customer_id,
        "warehouse_id": w["id"],
        "mapping": mapping,
    }
    r = await client.post("/v1/products/import", json=body)
    assert r.status_code == 200, r.text
    out = r.json()
    assert (out["created"], out["updated"], out["stocked"], out["units"]) == (2, 1, 2, 65)
    assert out["skipped"] == [
        {"row": 4, "reason": "No bin Z-99-99 in OAK: add it, or create missing bins"}
    ]

    products = {
        x["sku"]: x
        for x in (await client.get("/v1/products", params={"customer_id": customer_id})).json()[
            "items"
        ]
    }
    mug, tee = products["MUG-1"], products["TEE-M"]
    assert (mug["name"], mug["barcode"], mug["weight_lb"], mug["low_stock_at"]) == (
        "Ceramic mug",
        "0012345678905",
        "1.200",
        10,
    )
    assert mug["on_hand"] == 40 and [(b["bin_code"], b["quantity"]) for b in mug["bins"]] == [
        ("A-01-01", 40)
    ]
    assert tee["on_hand"] == 25 and tee["bins"][0]["bin_code"] == "A-01-02"  # case-insensitive
    cap = await get(client, existing["id"])
    assert cap["name"] == "Cap" and cap["weight_lb"] == "0.300"  # updated from the file
    ledger = (await client.get("/v1/inventory/movements", params={"product_id": mug["id"]})).json()[
        "items"
    ]
    assert [(m["kind"], m["quantity"], m["reference"]) for m in ledger] == [
        ("receive", 40, "Import opening.csv")
    ]

    # The same file again: no new products, and opening stock isn't added twice.
    again = (await client.post("/v1/products/import", json=body)).json()
    assert (again["created"], again["updated"], again["units"]) == (0, 3, 0)
    assert [n["row"] for n in again["stock_ignored"]] == [1, 2]
    assert (await get(client, mug["id"]))["on_hand"] == 40
    audit = (await client.get("/v1/audit")).text
    assert "Imported products from a file" in audit


async def test_customer_column_default_bin_and_bad_rows(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    other = await _customer(client)  # "Harbor Goods"
    stocked = await product(client, other["id"], sku="OLD-1")
    await receive(client, stocked["id"], w["bins"]["A-01-03"], 3)
    csv_text = (
        "sku,name,customer,qty,weight,origin\n"
        "A-1,Alpha,Test Retail,4,1,cn\n"
        "A-1,Alpha for Harbor,harbor goods,2,1,US\n"
        "A-1,Alpha again,Test Retail,1,1,US\n"
        "B-1,Beta,Nobody Inc,1,1,US\n"
        "C-1,Gamma,Test Retail,two,1,US\n"
        "D-1,Delta,Test Retail,1,heavy,US\n"
        "E-1,Echo,Test Retail,1,1,USA\n"
        ",No SKU,Test Retail,1,1,US\n"
        "F-1,,Test Retail,,,\n"
        "OLD-1,Old,Harbor Goods,9,1,US\n"
    )
    r = await client.post(
        "/v1/products/import",
        json={
            "data_base64": b64(csv_text),
            "warehouse_id": w["id"],
            "bin_id": w["bins"]["A-01-03"],
            "mapping": {
                "sku": "sku",
                "name": "name",
                "customer": "customer",
                "qty": "quantity",
                "weight": "weight_lb",
                "origin": "origin_country",
            },
        },
    )
    assert r.status_code == 200, r.text
    out = r.json()
    assert (out["created"], out["updated"], out["units"]) == (2, 1, 6)
    reasons = {n["row"]: n["reason"] for n in out["skipped"]}
    assert reasons == {
        3: "SKU A-1 is already in row 1",
        4: "No customer named “Nobody Inc”",
        5: "Quantity “two” isn't a whole number",
        6: "Weight “heavy” isn't a number",
        7: "Country of origin “USA” should be a 2-letter code (US, CN)",
        8: "Missing SKU",
        9: "A new product needs a name",
    }
    assert [n["row"] for n in out["stock_ignored"]] == [10]  # OLD-1 already had stock
    mine = (await client.get("/v1/products", params={"customer_id": customer_id})).json()["items"]
    assert [(x["sku"], x["origin_country"], x["on_hand"]) for x in mine] == [("A-1", "CN", 4)]
    theirs = (await client.get("/v1/products", params={"customer_id": other["id"]})).json()
    assert {x["sku"]: x["on_hand"] for x in theirs["items"]} == {"A-1": 2, "OLD-1": 3}


async def test_needs_a_sku_column_and_operators(
    client: AsyncClient, anon: AsyncClient, customer_id: str
):
    r = await client.post(
        "/v1/products/import",
        json={
            "data_base64": b64("a,b\n1,2\n"),
            "customer_id": customer_id,
            "mapping": {"a": "name"},
        },
    )
    assert r.status_code == 400 and "SKU" in r.text
    empty = await client.post(
        "/v1/products/import/preview", json={"data_base64": b64(""), "customer_id": customer_id}
    )
    assert empty.status_code == 400
    key = (await client.post("/v1/api-keys", json={"name": "ro", "access": "read"})).json()[
        "secret"
    ]
    ro = await anon.post(
        "/v1/products/import/preview",
        json={"data_base64": b64(CSV)},
        headers={"Authorization": f"Bearer {key}"},
    )
    assert ro.status_code == 403


async def test_missing_bins_can_be_created(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    csv_text = (
        "sku,name,qty,bin\n"
        "N-1,New one,5,b-02-01\n"
        "N-2,New two,3,B-02-01\n"
        "N-3,Bad code,1,B 02\n"
        "N-4,No stock,,C-09-09\n"
    )
    mapping = {"sku": "sku", "name": "name", "qty": "quantity", "bin": "bin"}
    base = {
        "data_base64": b64(csv_text),
        "customer_id": customer_id,
        "warehouse_id": w["id"],
        "create_bins": True,
    }
    preview = (await client.post("/v1/products/import/preview", json=base)).json()
    assert preview["new_bins"] == ["B-02-01"] and preview["needs_fix"] == 1
    assert "B 02" in preview["problems"][0]
    out = (await client.post("/v1/products/import", json={**base, "mapping": mapping})).json()
    assert out["bins_created"] == ["B-02-01"] and out["units"] == 8 and out["created"] == 3
    bins = {b["code"] for b in (await client.get(f"/v1/warehouses/{w['id']}/bins")).json()}
    assert "B-02-01" in bins and "C-09-09" not in bins  # no stock there: no bin needed
    # Without the option, an unknown bin is a row to fix.
    off = (
        await client.post(
            "/v1/products/import/preview",
            json={
                **base,
                "create_bins": False,
                "data_base64": b64("sku,name,qty,bin\nX-1,X,1,Z-1\n"),
            },
        )
    ).json()
    assert off["problems"] == ["Row 1: No bin Z-1 in OAK: add it, or create missing bins"]


def xlsx(rows: list[list[object]]) -> str:
    import io

    from openpyxl import Workbook
    from openpyxl.styles import PatternFill

    wb = Workbook()
    ws = wb.active
    for r in rows:
        ws.append(r)
    ws["J1"].fill = PatternFill("solid", fgColor="FFFF00")  # styled but empty
    buf = io.BytesIO()
    wb.save(buf)
    return base64.b64encode(buf.getvalue()).decode()


async def test_excel_files_import_like_csv(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    data = xlsx(
        [
            ["Item Code", "Product Name", "UPC", "Weight (lb)", "Qty", "Bin"],
            ["MUG-1", "Ceramic mug", "0012345678905", 1.2, 40.0, "A-01-01"],  # text barcode
            ["TEE-M", "T-shirt medium", 12345678905, 0.4, 25, "A-01-02"],  # number barcode
            [None, None, None, None, None, None],  # blank row
        ]
    )
    r = await client.post(
        "/v1/products/import/preview",
        json={"data_base64": data, "customer_id": customer_id, "warehouse_id": w["id"]},
    )
    assert r.status_code == 200, r.text
    p = r.json()
    assert [c["column"] for c in p["columns"]] == [
        "Item Code",
        "Product Name",
        "UPC",
        "Weight (lb)",
        "Qty",
        "Bin",
    ]  # the styled empty column J is dropped
    assert (p["rows"], p["new"], p["needs_fix"], p["units"]) == (2, 2, 0, 65)

    body = {
        "filename": "opening.xlsx",
        "data_base64": data,
        "customer_id": customer_id,
        "warehouse_id": w["id"],
        "mapping": {c["column"]: c["target"] for c in p["columns"]},
    }
    out = (await client.post("/v1/products/import", json=body)).json()
    assert (out["created"], out["units"]) == (2, 65)
    items = (await client.get("/v1/products", params={"customer_id": customer_id})).json()["items"]
    by = {x["sku"]: x for x in items}
    assert (by["MUG-1"]["barcode"], by["MUG-1"]["weight_lb"], by["MUG-1"]["on_hand"]) == (
        "0012345678905",
        "1.200",
        40,
    )
    assert (by["TEE-M"]["barcode"], by["TEE-M"]["on_hand"]) == ("12345678905", 25)


async def test_old_xls_and_broken_workbooks_are_refused(client: AsyncClient, customer_id: str):
    old = base64.b64encode(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\0" * 100).decode()
    r = await client.post(
        "/v1/products/import/preview", json={"data_base64": old, "customer_id": customer_id}
    )
    assert r.status_code == 400 and "Save it as .xlsx or CSV" in r.text
    broken = base64.b64encode(b"PK\x03\x04not really a zip").decode()
    r = await client.post(
        "/v1/products/import/preview", json={"data_base64": broken, "customer_id": customer_id}
    )
    assert r.status_code == 400 and "Excel (.xlsx)" in r.text


async def test_customers_import_from_excel(client: AsyncClient):
    data = xlsx([["Company", "Email"], ["Harbor Foods", "ops@harbor.example"]])
    r = await client.post("/v1/customers/import/preview", json={"data_base64": data})
    assert r.status_code == 200, r.text
    assert {c["column"]: c["target"] for c in r.json()["columns"]}["Company"] == "name"


async def _import(client: AsyncClient, csv_text: str, customer_id: str, w: dict, **extra):
    body = {
        "filename": "count.csv",
        "data_base64": b64(csv_text),
        "customer_id": customer_id,
        "warehouse_id": w["id"],
        **extra,
    }
    pre = (await client.post("/v1/products/import/preview", json=body)).json()
    body["mapping"] = {c["column"]: c["target"] for c in pre["columns"]}
    r = await client.post("/v1/products/import", json=body)
    assert r.status_code == 200, r.text
    return pre, r.json()


async def test_set_stock_from_the_file(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    mug = await product(client, customer_id, sku="MUG-1")
    cup = await product(client, customer_id, sku="CUP-1")
    plate = await product(client, customer_id, sku="PLT-1")
    bowl = await product(client, customer_id, sku="BWL-1")
    await receive(client, mug["id"], w["bins"]["A-01-01"], 40)
    await receive(client, cup["id"], w["bins"]["A-01-01"], 3)
    await receive(client, cup["id"], w["bins"]["A-01-02"], 4)  # two bins
    await receive(client, plate["id"], w["bins"]["A-01-03"], 9)
    await receive(client, bowl["id"], w["bins"]["A-01-03"], 6)
    count = "SKU,Qty\nMUG-1,38\nCUP-1,10\nPLT-1,9\nBWL-1,0\n"

    # Off (the default): quantities of stocked products are left out, as before.
    pre, out = await _import(client, count, customer_id, w)
    assert (pre["stock_ignored"], pre["stock_set"]) == (3, 0)  # BWL-1's 0 isn't a quantity
    assert out["stock_set"] == [] and "turn on setting stock" in out["stock_ignored"][0]["reason"]
    assert (await get(client, mug["id"]))["on_hand"] == 40

    # On: each product's only bin gets the file's number; two bins need a bin column.
    pre, out = await _import(client, count, customer_id, w, set_stock=True)
    assert (pre["stock_set"], pre["stock_change"], pre["needs_fix"]) == (2, -8, 1)
    assert pre["problems"] == [
        "Row 2: CUP-1 is in 2 bins in OAK (A-01-01, A-01-02): map a bin column or pick a bin"
    ]
    assert [(c["sku"], c["bin_code"], c["before"], c["after"]) for c in out["stock_set"]] == [
        ("MUG-1", "A-01-01", 40, 38),
        ("BWL-1", "A-01-03", 6, 0),  # a 0 empties the bin; PLT-1 already matches
    ]
    assert (await get(client, mug["id"]))["on_hand"] == 38
    assert (await get(client, bowl["id"]))["on_hand"] == 0
    ledger = (await client.get("/v1/inventory/movements", params={"product_id": mug["id"]})).json()
    adjust = ledger["items"][0]
    assert (adjust["kind"], adjust["quantity"], adjust["reference"]) == (
        "adjust",
        -2,
        "Import count.csv",
    )
    assert adjust["reason"] == "Set from an import file"

    # With a bin column, that bin is set (others stay as they are).
    _, out = await _import(
        client,
        "SKU,Qty,Bin\nCUP-1,1,A-01-02\nMUG-1,5,A-01-05\n",
        customer_id,
        w,
        set_stock=True,
        create_bins=True,
    )
    assert [(c["sku"], c["bin_code"], c["before"], c["after"]) for c in out["stock_set"]] == [
        ("CUP-1", "A-01-02", 4, 1),
        ("MUG-1", "A-01-05", 0, 5),
    ]
    assert out["bins_created"] == ["A-01-05"]
    assert (await get(client, cup["id"]))["on_hand"] == 4  # 3 in A-01-01 + 1
    assert (await get(client, mug["id"]))["on_hand"] == 43


async def test_set_stock_leaves_kits_and_new_products_alone(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    part = await product(client, customer_id, sku="PART-1")
    await receive(client, part["id"], w["bins"]["A-01-01"], 5)
    kit = await product(client, customer_id, sku="KIT-1")
    await client.put(
        f"/v1/products/{kit['id']}/components", json={"components": [{"product_id": part["id"]}]}
    )
    pre, out = await _import(
        client,
        "SKU,Name,Qty\nKIT-1,Kit,3\nNEW-1,New thing,7\n",
        customer_id,
        w,
        set_stock=True,
        bin_id=w["bins"]["A-01-02"],
    )
    assert (pre["stock_ignored"], pre["stocked"], pre["units"]) == (1, 1, 7)
    assert "is a kit" in out["stock_ignored"][0]["reason"]
    assert out["stock_set"] == [] and out["units"] == 7  # the new product gets opening stock


async def test_undo_an_import(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    cap = await product(client, customer_id, sku="CAP-1", name="Old cap name")
    bowl = await product(client, customer_id, sku="BWL-1")
    await receive(client, bowl["id"], w["bins"]["A-01-03"], 9)
    _, out = await _import(
        client,
        "SKU,Name,Qty,Bin\nMUG-1,Ceramic mug,40,A-01-01\nCAP-1,Cap,,\nBWL-1,Bowl,6,A-01-03\n",
        customer_id,
        w,
        set_stock=True,
    )
    assert (out["created"], out["units"], len(out["stock_set"])) == (1, 40, 1)
    listed = (await client.get("/v1/products/imports")).json()
    assert listed[0]["id"] == out["import_id"] and listed[0]["can_undo"] is True
    assert (listed[0]["created"], listed[0]["units"], listed[0]["stock_set"]) == (1, 40, 1)
    mug_id = next(
        x["id"] for x in (await client.get("/v1/products", params={"q": "MUG-1"})).json()["items"]
    )

    r = await client.post(f"/v1/products/imports/{out['import_id']}/undo")
    assert r.status_code == 200, r.text
    u = r.json()
    assert (u["retired"], u["restored"], u["movements_reversed"]) == (1, 2, 2)
    assert u["units_reversed"] == 43 and u["batch"]["undone_at"] and not u["batch"]["can_undo"]
    mug = await get(client, mug_id)
    assert mug["is_active"] is False and mug["on_hand"] == 0
    assert (await get(client, cap["id"]))["name"] == "Old cap name"
    b = await get(client, bowl["id"])
    assert (b["name"], b["on_hand"]) == (bowl["name"], 9)  # back to 9 from the file's 6
    ledger = (await client.get("/v1/inventory/movements", params={"product_id": mug_id})).json()
    assert [(m["kind"], m["quantity"], m["reference"]) for m in ledger["items"]] == [
        ("adjust", -40, "Undo import count.csv"),
        ("receive", 40, "Import count.csv"),
    ]
    again = await client.post(f"/v1/products/imports/{out['import_id']}/undo")
    assert again.status_code == 400 and "already undone" in again.text
    assert "Undid a product import" in (await client.get("/v1/audit")).text

    # Importing it again brings the retired product back.
    _, out2 = await _import(client, "SKU,Name\nMUG-1,Ceramic mug\n", customer_id, w)
    assert out2["updated"] == 1 and (await get(client, mug_id))["is_active"] is True


async def test_undo_is_refused_once_things_changed(client: AsyncClient, customer_id: str):
    w = await warehouse(client)
    cap = await product(client, customer_id, sku="CAP-1", name="Old cap name")
    _, out = await _import(
        client, "SKU,Name,Qty,Bin\nMUG-1,Ceramic mug,40,A-01-01\nCAP-1,Cap,,\n", customer_id, w
    )
    mug_id = next(
        x["id"] for x in (await client.get("/v1/products", params={"q": "MUG-1"})).json()["items"]
    )
    await client.post(
        "/v1/inventory/adjust",
        json={"product_id": mug_id, "bin_id": w["bins"]["A-01-01"], "quantity": -1, "reason": "x"},
    )
    await client.patch(f"/v1/products/{cap['id']}", json={"name": "Cap, renamed by hand"})
    listed = (await client.get("/v1/products/imports")).json()[0]
    assert listed["can_undo"] is False
    assert listed["blocked_by"] == [
        "Stock has moved since for MUG-1",
        "Edited since: CAP-1",
    ]
    r = await client.post(f"/v1/products/imports/{out['import_id']}/undo")
    assert r.status_code == 400 and "can't be undone" in r.text
    assert (await get(client, mug_id))["on_hand"] == 39  # nothing was touched
