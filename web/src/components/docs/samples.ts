/**
 * Code samples for the developer guide, one per language. Plain strings: the docs page passes
 * the API base URL in. Kept dependency-light: Node uses fetch (Node 18+), Ruby and Go the
 * standard library, PHP Guzzle, Rust reqwest + serde_json.
 */

export type Lang = "curl" | "node" | "python" | "php" | "ruby" | "go" | "rust";
export type Samples = Partial<Record<Lang, string>>;

export const LANGS: { id: Lang; label: string }[] = [
  { id: "curl", label: "cURL" },
  { id: "node", label: "Node.js" },
  { id: "python", label: "Python" },
  { id: "php", label: "PHP" },
  { id: "ruby", label: "Ruby" },
  { id: "go", label: "Go" },
  { id: "rust", label: "Rust" },
];

export function guideSamples(base: string) {
  const firstCall: Samples = {
    curl: `curl "${base}/v1/shipments?limit=5" \\
  -H "Authorization: Bearer $LANEWISE_KEY"`,

    node: `// Node 18+ (built-in fetch), run as an ES module
const BASE = "${base}";
const headers = { Authorization: \`Bearer \${process.env.LANEWISE_KEY}\` };

const res = await fetch(\`\${BASE}/v1/shipments?limit=5\`, { headers });
if (!res.ok) throw new Error(\`\${res.status} \${await res.text()}\`);
const { items } = await res.json();
for (const s of items) console.log(s.number, s.status);`,

    python: `import os
import httpx

client = httpx.Client(
    base_url="${base}",
    headers={"Authorization": f"Bearer {os.environ['LANEWISE_KEY']}"},
)
res = client.get("/v1/shipments", params={"limit": 5})
res.raise_for_status()
for s in res.json()["items"]:
    print(s["number"], s["status"])`,

    php: `<?php
// composer require guzzlehttp/guzzle
require 'vendor/autoload.php';

use GuzzleHttp\\Client;

$client = new Client([
    'base_uri' => '${base}',
    'headers' => ['Authorization' => 'Bearer ' . getenv('LANEWISE_KEY')],
]);

$res = $client->get('/v1/shipments', ['query' => ['limit' => 5]]);
$page = json_decode((string) $res->getBody(), true);
foreach ($page['items'] as $s) {
    echo $s['number'], ' ', $s['status'], PHP_EOL;
}`,

    ruby: `require "json"
require "net/http"

BASE = "${base}"
KEY = ENV.fetch("LANEWISE_KEY")

# Calls the API and returns the parsed JSON; raises on any error.
def lanewise(method, path, body: nil, headers: {})
  uri = URI("#{BASE}#{path}")
  req = Net::HTTP.const_get(method.capitalize).new(uri, { "Authorization" => "Bearer #{KEY}" }.merge(headers))
  if body
    req["Content-Type"] = "application/json"
    req.body = JSON.generate(body)
  end
  res = Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == "https") { |http| http.request(req) }
  raise "#{res.code} #{res.body}" unless res.is_a?(Net::HTTPSuccess)
  JSON.parse(res.body)
end

lanewise(:get, "/v1/shipments?limit=5")["items"].each do |s|
  puts "#{s["number"]} #{s["status"]}"
end`,

    go: `package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
)

const base = "${base}"

// call sends a request and decodes the JSON answer; it panics on any error.
func call(method, path string, body any, headers map[string]string) map[string]any {
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			panic(err)
		}
		r = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, base+path, r)
	if err != nil {
		panic(err)
	}
	req.Header.Set("Authorization", "Bearer "+os.Getenv("LANEWISE_KEY"))
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		panic(err)
	}
	defer res.Body.Close()
	var out map[string]any
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		panic(err)
	}
	if res.StatusCode >= 300 {
		panic(fmt.Sprint(res.Status, " ", out))
	}
	return out
}

func main() {
	page := call("GET", "/v1/shipments?limit=5", nil, nil)
	for _, item := range page["items"].([]any) {
		s := item.(map[string]any)
		fmt.Println(s["number"], s["status"])
	}
}`,

    rust: `// Cargo.toml:
// reqwest = { version = "0.12", features = ["blocking", "json"] }
// serde_json = "1"
use reqwest::blocking::Client;
use serde_json::Value;

const BASE: &str = "${base}";

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let key = std::env::var("LANEWISE_KEY")?;
    let page: Value = Client::new()
        .get(format!("{BASE}/v1/shipments"))
        .query(&[("limit", "5")])
        .bearer_auth(&key)
        .send()?
        .error_for_status()?
        .json()?;
    if let Some(items) = page["items"].as_array() {
        for s in items {
            println!(
                "{} {}",
                s["number"].as_str().unwrap_or(""),
                s["status"].as_str().unwrap_or("")
            );
        }
    }
    Ok(())
}`,
  };

  const buyLabel: Samples = {
    curl: `# Rates from every carrier the key may use
curl -X POST "${base}/v1/shipments/$SHIPMENT_ID/rates" \\
  -H "Authorization: Bearer $LANEWISE_KEY"

# Buy one: copy carrier, carrier_account_id and service_code from a quote
curl -X POST "${base}/v1/shipments/$SHIPMENT_ID/label" \\
  -H "Authorization: Bearer $LANEWISE_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: $(uuidgen)" \\
  -d '{"carrier": "ups", "carrier_account_id": "…", "service_code": "03"}'`,

    node: `import { randomUUID } from "node:crypto";

// BASE and headers as in the first example
async function buyCheapest(shipmentId) {
  const rates = await fetch(\`\${BASE}/v1/shipments/\${shipmentId}/rates\`, { method: "POST", headers });
  if (!rates.ok) throw new Error(await rates.text());
  const { quotes } = await rates.json();
  const quote = quotes.reduce((a, b) => (Number(b.amount) < Number(a.amount) ? b : a));

  const res = await fetch(\`\${BASE}/v1/shipments/\${shipmentId}/label\`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      carrier: quote.carrier,
      carrier_account_id: quote.carrier_account_id,
      service_code: quote.service_code,
    }),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json(); // the shipment, now with tracking_number
}`,

    python: `import uuid

# client as in the first example
def buy_cheapest(shipment_id: str) -> dict:
    rates = client.post(f"/v1/shipments/{shipment_id}/rates")
    rates.raise_for_status()
    quote = min(rates.json()["quotes"], key=lambda q: float(q["amount"]))
    res = client.post(
        f"/v1/shipments/{shipment_id}/label",
        headers={"Idempotency-Key": str(uuid.uuid4())},
        json={k: quote[k] for k in ("carrier", "carrier_account_id", "service_code")},
    )
    res.raise_for_status()
    return res.json()  # the shipment, now with tracking_number`,

    php: `<?php
// $client as in the first example
function buyCheapest(GuzzleHttp\\Client $client, string $shipmentId): array
{
    $rates = json_decode((string) $client->post("/v1/shipments/$shipmentId/rates")->getBody(), true);
    $quotes = $rates['quotes'];
    usort($quotes, fn ($a, $b) => (float) $a['amount'] <=> (float) $b['amount']);
    $quote = $quotes[0];

    $res = $client->post("/v1/shipments/$shipmentId/label", [
        'headers' => ['Idempotency-Key' => bin2hex(random_bytes(16))],
        'json' => [
            'carrier' => $quote['carrier'],
            'carrier_account_id' => $quote['carrier_account_id'],
            'service_code' => $quote['service_code'],
        ],
    ]);
    return json_decode((string) $res->getBody(), true); // the shipment, with tracking_number
}`,

    ruby: `require "securerandom"

# lanewise() as in the first example
def buy_cheapest(shipment_id)
  quotes = lanewise(:post, "/v1/shipments/#{shipment_id}/rates")["quotes"]
  quote = quotes.min_by { |q| q["amount"].to_f }
  lanewise(:post, "/v1/shipments/#{shipment_id}/label",
           headers: { "Idempotency-Key" => SecureRandom.uuid },
           body: quote.slice("carrier", "carrier_account_id", "service_code"))
end`,

    go: `// call() as in the first example; add "crypto/rand", "encoding/hex" and "strconv" to the imports.
func buyCheapest(shipmentID string) map[string]any {
	rates := call("POST", "/v1/shipments/"+shipmentID+"/rates", nil, nil)
	var quote map[string]any
	best := 0.0
	for _, q := range rates["quotes"].([]any) {
		q := q.(map[string]any)
		amount, _ := strconv.ParseFloat(q["amount"].(string), 64)
		if quote == nil || amount < best {
			quote, best = q, amount
		}
	}
	if quote == nil {
		panic("no quotes")
	}
	key := make([]byte, 16)
	if _, err := rand.Read(key); err != nil {
		panic(err)
	}
	body := map[string]any{
		"carrier":            quote["carrier"],
		"carrier_account_id": quote["carrier_account_id"],
		"service_code":       quote["service_code"],
	}
	// The shipment, now with tracking_number.
	return call("POST", "/v1/shipments/"+shipmentID+"/label", body,
		map[string]string{"Idempotency-Key": hex.EncodeToString(key)})
}`,

    rust: `// Also in Cargo.toml: uuid = { version = "1", features = ["v4"] }
// BASE as in the first example.
use reqwest::blocking::Client;
use serde_json::{json, Value};

fn buy_cheapest(
    client: &Client,
    key: &str,
    shipment_id: &str,
) -> Result<Value, Box<dyn std::error::Error>> {
    let rates: Value = client
        .post(format!("{BASE}/v1/shipments/{shipment_id}/rates"))
        .bearer_auth(key)
        .send()?
        .error_for_status()?
        .json()?;
    let quote = rates["quotes"]
        .as_array()
        .and_then(|qs| qs.iter().min_by(|a, b| price(a).total_cmp(&price(b))))
        .ok_or("no quotes")?;
    let shipment: Value = client
        .post(format!("{BASE}/v1/shipments/{shipment_id}/label"))
        .bearer_auth(key)
        .header("Idempotency-Key", uuid::Uuid::new_v4().to_string())
        .json(&json!({
            "carrier": quote["carrier"],
            "carrier_account_id": quote["carrier_account_id"],
            "service_code": quote["service_code"],
        }))
        .send()?
        .error_for_status()?
        .json()?;
    Ok(shipment) // now with tracking_number
}

fn price(quote: &Value) -> f64 {
    quote["amount"]
        .as_str()
        .and_then(|a| a.parse().ok())
        .unwrap_or(f64::MAX)
}`,
  };

  const retry: Samples = {
    curl: `# curl 7.66+ waits for Retry-After and tries again on 429
curl --retry 5 "${base}/v1/shipments" -H "Authorization: Bearer $LANEWISE_KEY"`,

    node: `// BASE and headers as in the first example
async function call(path, init = {}) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(BASE + path, { ...init, headers: { ...headers, ...init.headers } });
    if (res.status !== 429) return res;
    const wait = Number(res.headers.get("Retry-After") ?? 1);
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
  }
  throw new Error("Still rate limited after 5 tries");
}`,

    python: `import time
import httpx

def call(client: httpx.Client, method: str, path: str, **kw) -> httpx.Response:
    for _ in range(5):
        r = client.request(method, path, **kw)
        if r.status_code != 429:
            return r
        time.sleep(int(r.headers.get("Retry-After", "1")))
    return r`,

    php: `<?php
function call(GuzzleHttp\\Client $client, string $method, string $path, array $options = [])
{
    for ($attempt = 0; $attempt < 5; $attempt++) {
        $res = $client->request($method, $path, $options + ['http_errors' => false]);
        if ($res->getStatusCode() !== 429) {
            return $res;
        }
        sleep((int) ($res->getHeaderLine('Retry-After') ?: 1));
    }
    throw new RuntimeException('Still rate limited after 5 tries');
}`,

    ruby: `# Wrap any Net::HTTP call: with_retry { http.request(req) }
def with_retry(tries: 5)
  tries.times do
    res = yield
    return res unless res.code == "429"
    sleep(Integer(res["Retry-After"] || 1))
  end
  raise "Still rate limited after #{tries} tries"
end`,

    go: `// For requests without a body (a body is used up by the first try).
// Imports: "errors", "net/http", "strconv", "time".
func do(req *http.Request) (*http.Response, error) {
	for attempt := 0; attempt < 5; attempt++ {
		res, err := http.DefaultClient.Do(req)
		if err != nil || res.StatusCode != http.StatusTooManyRequests {
			return res, err
		}
		res.Body.Close()
		wait, _ := strconv.Atoi(res.Header.Get("Retry-After"))
		time.Sleep(time.Duration(max(wait, 1)) * time.Second)
	}
	return nil, errors.New("still rate limited after 5 tries")
}`,

    rust: `use reqwest::blocking::{RequestBuilder, Response};
use reqwest::StatusCode;
use std::time::Duration;

// \`make\` builds the request afresh for each try, so bodies work too.
fn send_with_retry(make: impl Fn() -> RequestBuilder) -> reqwest::Result<Response> {
    for _ in 0..4 {
        let res = make().send()?;
        if res.status() != StatusCode::TOO_MANY_REQUESTS {
            return Ok(res);
        }
        let wait = res
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse().ok())
            .unwrap_or(1);
        std::thread::sleep(Duration::from_secs(wait));
    }
    make().send()
}`,
  };

  const verify: Samples = {
    node: `import crypto from "node:crypto";

export function verify(secret, header, rawBody, tolerance = 300) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=", 2)));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > tolerance) return false;
  const expected = crypto.createHmac("sha256", secret).update(\`\${parts.t}.\`).update(rawBody).digest("hex");
  const a = Buffer.from(expected), b = Buffer.from(parts.v1 ?? "");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}`,

    python: `import hashlib, hmac, time

def verify(secret: str, header: str, raw_body: bytes, tolerance: int = 300) -> bool:
    parts = dict(p.split("=", 1) for p in header.split(",") if "=" in p)
    t, sig = parts.get("t", ""), parts.get("v1", "")
    if not t.isdigit() or abs(time.time() - int(t)) > tolerance:
        return False
    expected = hmac.new(secret.encode(), f"{t}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, sig)`,

    php: `<?php
// $rawBody = file_get_contents('php://input');
// $header = $_SERVER['HTTP_LANEWISE_SIGNATURE'] ?? '';
function verify(string $secret, string $header, string $rawBody, int $tolerance = 300): bool
{
    $parts = [];
    foreach (explode(',', $header) as $pair) {
        [$k, $v] = array_pad(explode('=', $pair, 2), 2, '');
        $parts[$k] = $v;
    }
    $t = $parts['t'] ?? '';
    if (!ctype_digit($t) || abs(time() - (int) $t) > $tolerance) {
        return false;
    }
    $expected = hash_hmac('sha256', $t . '.' . $rawBody, $secret);
    return hash_equals($expected, $parts['v1'] ?? '');
}`,

    ruby: `require "openssl"

# raw_body: request.raw_post (Rails) or request.body.read (Rack)
def verify(secret, header, raw_body, tolerance: 300)
  parts = header.split(",").map { |p| p.split("=", 2) }.select { |kv| kv.size == 2 }.to_h
  t = parts["t"].to_s
  return false unless t.match?(/\\A\\d+\\z/) && (Time.now.to_i - t.to_i).abs <= tolerance
  expected = OpenSSL::HMAC.hexdigest("SHA256", secret, "#{t}.#{raw_body}")
  OpenSSL.secure_compare(expected, parts["v1"].to_s)
end`,

    go: `import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"strings"
	"time"
)

func Verify(secret, header string, rawBody []byte, tolerance time.Duration) bool {
	var t, sig string
	for _, p := range strings.Split(header, ",") {
		k, v, _ := strings.Cut(p, "=")
		switch k {
		case "t":
			t = v
		case "v1":
			sig = v
		}
	}
	ts, err := strconv.ParseInt(t, 10, 64)
	if err != nil || time.Since(time.Unix(ts, 0)).Abs() > tolerance {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(t + "."))
	mac.Write(rawBody)
	expected := hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(expected), []byte(sig))
}`,

    rust: `// Cargo.toml: hmac = "0.12", sha2 = "0.10", hex = "0.4"
use hmac::{Hmac, Mac};
use sha2::Sha256;
use std::time::{SystemTime, UNIX_EPOCH};

pub fn verify(secret: &[u8], header: &str, raw_body: &[u8], tolerance: u64) -> bool {
    let (mut t, mut sig) = ("", "");
    for part in header.split(',') {
        match part.split_once('=') {
            Some(("t", v)) => t = v,
            Some(("v1", v)) => sig = v,
            _ => {}
        }
    }
    let Ok(ts) = t.parse::<u64>() else {
        return false;
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if now.abs_diff(ts) > tolerance {
        return false;
    }
    let Ok(sig) = hex::decode(sig) else {
        return false;
    };
    let mut mac = Hmac::<Sha256>::new_from_slice(secret).expect("HMAC takes any key length");
    mac.update(format!("{t}.").as_bytes());
    mac.update(raw_body);
    mac.verify_slice(&sig).is_ok() // constant-time comparison
}`,
  };

  const page: Samples = {
    curl: `curl "${base}/v1/shipments?limit=50&offset=50" \\
  -H "Authorization: Bearer $LANEWISE_KEY"`,
    node: `// Every shipment, 50 at a time (BASE and headers as in the first example)
for (let offset = 0, total = Infinity; offset < total; offset += 50) {
  const page = await (await fetch(\`\${BASE}/v1/shipments?limit=50&offset=\${offset}\`, { headers })).json();
  total = page.total;
  for (const s of page.items) console.log(s.number);
}`,
    python: `offset, total = 0, None
while total is None or offset < total:
    page = client.get("/v1/shipments", params={"limit": 50, "offset": offset}).json()
    total = page["total"]
    for s in page["items"]:
        print(s["number"])
    offset += 50`,
    php: `<?php
$offset = 0;
do {
    $res = $client->get('/v1/shipments', ['query' => ['limit' => 50, 'offset' => $offset]]);
    $page = json_decode((string) $res->getBody(), true);
    foreach ($page['items'] as $s) {
        echo $s['number'], PHP_EOL;
    }
    $offset += 50;
} while ($offset < $page['total']);`,
    ruby: `offset = 0
loop do
  page = lanewise(:get, "/v1/shipments?limit=50&offset=#{offset}")
  page["items"].each { |s| puts s["number"] }
  offset += 50
  break if offset >= page["total"]
end`,
    go: `for offset := 0; ; offset += 50 {
	page := call("GET", fmt.Sprintf("/v1/shipments?limit=50&offset=%d", offset), nil, nil)
	for _, item := range page["items"].([]any) {
		fmt.Println(item.(map[string]any)["number"])
	}
	if float64(offset+50) >= page["total"].(float64) {
		break
	}
}`,
    rust: `let client = Client::new();
let mut offset = 0;
loop {
    let page: Value = client
        .get(format!("{BASE}/v1/shipments"))
        .query(&[("limit", 50), ("offset", offset)])
        .bearer_auth(&key)
        .send()?
        .error_for_status()?
        .json()?;
    for s in page["items"].as_array().into_iter().flatten() {
        println!("{}", s["number"].as_str().unwrap_or(""));
    }
    offset += 50;
    if offset >= page["total"].as_u64().unwrap_or(0) {
        break;
    }
}`,
  };

  return { firstCall, buyLabel, retry, verify, page };
}
