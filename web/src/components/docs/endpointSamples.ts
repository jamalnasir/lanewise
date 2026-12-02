/**
 * A ready-to-run sample for one endpoint, in every language of the docs. The request body is an
 * example built from the endpoint's required fields (placeholders by type), so a sample shows
 * the real shape of the call; readers swap in their own values.
 */

import type { Samples } from "./samples";

export type Field = { name: string; type: string; required: boolean; description: string };
export type Models = Record<string, { description: string; fields: Field[] }>;
export type EndpointLike = {
  method: string;
  path: string;
  params: { name: string; in: string; type: string; required: boolean }[];
  body: string | null;
  body_type: string | null;
  response: string | null;
  status: number;
};

export type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

// ---------------------------------------------------------------- example values

function example(type: string, models: Models, depth: number): Json {
  const t = type.split(" | ").find((p) => p !== "null") ?? "null";
  if (t === "null") return null;
  if (t.startsWith('"')) return JSON.parse(t) as string; // an enum: its first value
  if (t.endsWith("[]")) {
    const inner = t.slice(0, -2);
    return models[inner] && depth < 3 ? [example(inner, models, depth + 1)] : [];
  }
  if (models[t]) return depth < 3 ? object(t, models, depth + 1) : {};
  if (t.startsWith("string (uuid)")) return "00000000-0000-0000-0000-000000000000";
  if (t.startsWith("string (date-time)")) return "2026-12-03T09:00:00Z";
  if (t.startsWith("string (date)")) return "2026-12-03";
  if (t.startsWith("string (email)")) return "name@example.com";
  if (t.startsWith("string (decimal)")) return "10.00";
  if (t.startsWith("string")) return "…";
  if (t.startsWith("integer")) return 1;
  if (t.startsWith("number")) return 1.5;
  if (t.startsWith("boolean")) return true;
  if (t.startsWith("object")) return {};
  return "…";
}

function object(name: string, models: Models, depth = 0): { [k: string]: Json } {
  const fields = models[name]?.fields ?? [];
  const pick = fields.filter((f) => f.required);
  const shown = pick.length ? pick : fields.slice(0, 2); // optional-only bodies (updates): show two
  return Object.fromEntries(shown.map((f) => [f.name, example(f.type, models, depth)]));
}

// ---------------------------------------------------------------- per-language printers

const pad = (n: number, unit = "  ") => unit.repeat(n);

/** JSON-like literal; `ws` decides keys/brackets per language. */
function literal(
  v: Json,
  lvl: number,
  o: {
    unit?: string;
    str: (s: string) => string;
    obj: [string, string];
    arr: [string, string];
    kv: (k: string, v: string) => string;
    nul: string;
    bool?: (b: boolean) => string;
  },
): string {
  const unit = o.unit ?? "  ";
  if (v === null) return o.nul;
  if (typeof v === "boolean") return o.bool ? o.bool(v) : String(v);
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : v.toFixed(1);
  if (typeof v === "string") return o.str(v);
  if (Array.isArray(v)) {
    if (!v.length) return o.arr[0] + o.arr[1];
    return `${o.arr[0]}\n${v.map((x) => pad(lvl + 1, unit) + literal(x, lvl + 1, o) + ",").join("\n")}\n${pad(lvl, unit)}${o.arr[1]}`;
  }
  const entries = Object.entries(v);
  if (!entries.length) return o.obj[0] + o.obj[1];
  return `${o.obj[0]}\n${entries.map(([k, x]) => pad(lvl + 1, unit) + o.kv(k, literal(x, lvl + 1, o)) + ",").join("\n")}\n${pad(lvl, unit)}${o.obj[1]}`;
}

const dq = (s: string) => JSON.stringify(s);
const sq = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

const jsLit = (v: Json, lvl: number) =>
  literal(v, lvl, { str: dq, obj: ["{", "}"], arr: ["[", "]"], kv: (k, x) => `${/^[a-z_][a-z0-9_]*$/i.test(k) ? k : dq(k)}: ${x}`, nul: "null" });
const pyLit = (v: Json, lvl: number) =>
  literal(v, lvl, {
    unit: "    ",
    str: dq,
    obj: ["{", "}"],
    arr: ["[", "]"],
    kv: (k, x) => `${dq(k)}: ${x}`,
    nul: "None",
    bool: (b) => (b ? "True" : "False"),
  });
const phpLit = (v: Json, lvl: number) =>
  literal(v, lvl, { unit: "    ", str: sq, obj: ["[", "]"], arr: ["[", "]"], kv: (k, x) => `${sq(k)} => ${x}`, nul: "null" });
const rbLit = (v: Json, lvl: number) => literal(v, lvl, { str: dq, obj: ["{", "}"], arr: ["[", "]"], kv: (k, x) => `${dq(k)} => ${x}`, nul: "nil" });
const rsLit = (v: Json, lvl: number) =>
  literal(v, lvl, { unit: "    ", str: dq, obj: ["{", "}"], arr: ["[", "]"], kv: (k, x) => `${dq(k)}: ${x}`, nul: "null" });

/** Go composite literal, aligned the way gofmt aligns consecutive one-line key: value pairs. */
function goLit(v: Json, lvl: number): string {
  if (v === null) return "nil";
  if (typeof v === "boolean") return String(v);
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : v.toFixed(1);
  if (typeof v === "string") return dq(v);
  const ind = "\t".repeat(lvl + 1);
  if (Array.isArray(v)) {
    if (!v.length) return "[]any{}";
    return `[]any{\n${v.map((x) => `${ind}${goLit(x, lvl + 1)},`).join("\n")}\n${"\t".repeat(lvl)}}`;
  }
  const entries = Object.entries(v).map(([k, x]) => [dq(k) + ":", goLit(x, lvl + 1)] as const);
  if (!entries.length) return "map[string]any{}";
  // gofmt aligns values within runs of single-line entries; a multi-line value ends a run.
  const lines: string[] = [];
  let run: (readonly [string, string])[] = [];
  const flush = () => {
    const w = Math.max(...run.map(([k]) => k.length));
    for (const [k, x] of run) lines.push(`${ind}${k.padEnd(w)} ${x},`);
    run = [];
  };
  for (const e of entries) {
    if (e[1].includes("\n")) {
      if (run.length) flush();
      lines.push(`${ind}${e[0]} ${e[1]},`);
    } else run.push(e);
  }
  if (run.length) flush();
  return `map[string]any{\n${lines.join("\n")}\n${"\t".repeat(lvl)}}`;
}

// ---------------------------------------------------------------- names

const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const goName = (s: string) => camel(s).replace(/Id$/, "ID");
const phpName = (s: string) => "$" + camel(s);

function parts(e: EndpointLike) {
  const vars = e.params.filter((p) => p.in === "path").map((p) => p.name);
  const query = e.params.filter((p) => p.in === "query" && p.required).map((p) => `${p.name}=${encodeURIComponent(String(example(p.type, {}, 0)))}`);
  const qs = query.length ? `?${query.join("&")}` : "";
  const idem = e.params.some((p) => p.name === "Idempotency-Key");
  const kind: "json" | "file" | "none" = e.status === 204 ? "none" : e.response ? "json" : "file";
  const segments = e.path.split("/").filter(Boolean);
  const file = segments.filter((s) => !s.startsWith("{")).pop() ?? "download";
  return { vars, qs, idem, kind, file };
}

// ---------------------------------------------------------------- samples

/** The example JSON body for an endpoint (null when it takes none). Run on the server. */
export function exampleBody(e: EndpointLike, models: Models): Json | null {
  if (e.body_type !== "application/json" || !e.body) return null;
  return models[e.body] ? object(e.body, models) : {};
}

export function endpointSamples(e: EndpointLike, body: Json | null, base: string): Samples {
  const { vars, qs, idem, kind, file } = parts(e);
  const M = e.method.toUpperCase();
  const placeholder = (v: string) => `<${v}>`;

  // ---- cURL
  const curlPath = e.path.replace(/\{(\w+)\}/g, (_, n: string) => `$${n.toUpperCase()}`);
  const curl = [
    `curl -X ${M} "${base}${curlPath}${qs}"`,
    `  -H "Authorization: Bearer $LANEWISE_KEY"`,
    ...(idem ? [`  -H "Idempotency-Key: $(uuidgen)"`] : []),
    ...(body
      ? [`  -H "Content-Type: application/json"`, `  -d '${JSON.stringify(body, null, 2).replace(/'/g, "'\\''").replace(/\n/g, "\n  ")}'`]
      : []),
    ...(kind === "file" ? [`  -o ${file}`] : []),
  ].join(" \\\n");

  // ---- Node.js
  const nodeUrl = "`${BASE}" + e.path.replace(/\{(\w+)\}/g, (_, n: string) => "${" + camel(n) + "}") + qs + "`";
  const nodeHeaders = [
    "Authorization: `Bearer ${process.env.LANEWISE_KEY}`",
    ...(body ? ['"Content-Type": "application/json"'] : []),
    ...(idem ? ['"Idempotency-Key": crypto.randomUUID()'] : []),
  ];
  const node = [
    ...(kind === "file" ? ['import { writeFile } from "node:fs/promises";', ""] : []),
    `const BASE = ${dq(base)};`,
    ...vars.map((v) => `const ${camel(v)} = ${dq(placeholder(v))};`),
    "",
    `const res = await fetch(${nodeUrl}, {`,
    ...(M !== "GET" ? [`  method: ${dq(M)},`] : []),
    `  headers: {`,
    ...nodeHeaders.map((h) => `    ${h},`),
    `  },`,
    ...(body ? [`  body: JSON.stringify(${jsLit(body, 1)}),`] : []),
    `});`,
    "if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);",
    ...(kind === "json" ? ["console.log(await res.json());"] : []),
    ...(kind === "file" ? [`await writeFile(${dq(file)}, Buffer.from(await res.arrayBuffer()));`] : []),
  ].join("\n");

  // ---- Python
  const pyImports = ["import os", ...(idem ? ["import uuid"] : []), ...(kind === "file" ? ["from pathlib import Path"] : [])];
  const python = [
    ...pyImports,
    "",
    "import httpx",
    "",
    `BASE = ${dq(base)}`,
    ...vars.map((v) => `${v} = ${dq(placeholder(v))}`),
    "",
    "res = httpx.request(",
    `    ${dq(M)},`,
    `    f"{BASE}${e.path}${qs}",`,
    "    headers={",
    `        "Authorization": f"Bearer {os.environ['LANEWISE_KEY']}",`,
    ...(idem ? [`        "Idempotency-Key": str(uuid.uuid4()),`] : []),
    "    },",
    ...(body ? [`    json=${pyLit(body, 1)},`] : []),
    ")",
    "res.raise_for_status()",
    ...(kind === "json" ? ["print(res.json())"] : []),
    ...(kind === "file" ? [`Path(${dq(file)}).write_bytes(res.content)`] : []),
  ].join("\n");

  // ---- PHP
  const phpPath = e.path.replace(/\{(\w+)\}/g, (_, n: string) => phpName(n));
  const php = [
    "<?php",
    "// composer require guzzlehttp/guzzle",
    "require 'vendor/autoload.php';",
    "",
    `$client = new GuzzleHttp\\Client(['base_uri' => ${sq(base)}]);`,
    ...vars.map((v) => `${phpName(v)} = ${sq(placeholder(v))};`),
    "",
    `$res = $client->request(${sq(M)}, ${vars.length ? dq(phpPath + qs) : sq(e.path + qs)}, [`,
    "    'headers' => [",
    "        'Authorization' => 'Bearer ' . getenv('LANEWISE_KEY'),",
    ...(idem ? ["        'Idempotency-Key' => bin2hex(random_bytes(16)),"] : []),
    "    ],",
    ...(body ? [`    'json' => ${phpLit(body, 1)},`] : []),
    "]);",
    ...(kind === "json" ? ["print_r(json_decode((string) $res->getBody(), true));"] : []),
    ...(kind === "file" ? [`file_put_contents(${sq(file)}, (string) $res->getBody());`] : []),
  ].join("\n");

  // ---- Ruby
  const rbClass = M.charAt(0) + M.slice(1).toLowerCase();
  const ruby = [
    ...(body || kind === "json" ? ['require "json"'] : []),
    'require "net/http"',
    ...(idem ? ['require "securerandom"'] : []),
    "",
    `BASE = ${dq(base)}`,
    ...vars.map((v) => `${v} = ${dq(placeholder(v))}`),
    "",
    `uri = URI("#{BASE}${e.path.replace(/\{(\w+)\}/g, "#{$1}")}${qs}")`,
    `req = Net::HTTP::${rbClass}.new(uri)`,
    'req["Authorization"] = "Bearer #{ENV.fetch("LANEWISE_KEY")}"',
    ...(idem ? ['req["Idempotency-Key"] = SecureRandom.uuid'] : []),
    ...(body ? ['req["Content-Type"] = "application/json"', `req.body = JSON.generate(${rbLit(body, 0)})`] : []),
    'res = Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == "https") { |http| http.request(req) }',
    'raise "#{res.code} #{res.body}" unless res.is_a?(Net::HTTPSuccess)',
    ...(kind === "json" ? ["puts JSON.parse(res.body)"] : []),
    ...(kind === "file" ? [`File.binwrite(${dq(file)}, res.body)`] : []),
  ].join("\n");

  // ---- Go
  // "base/v1/x/" + idVar + "/y?q=1": literal pieces quoted, path variables in between.
  const goUrl = (base + e.path + qs)
    .split(/\{(\w+)\}/)
    .map((t, i) => (i % 2 ? goName(t) : t ? dq(t) : ""))
    .filter(Boolean)
    .join("+");
  const goImports = [
    ...(body ? ["bytes"] : []),
    ...(idem ? ["crypto/rand", "encoding/hex"] : []),
    ...(body ? ["encoding/json"] : []),
    "fmt",
    "io",
    "net/http",
    "os",
  ];
  const go = [
    "package main",
    "",
    "import (",
    ...goImports.map((i) => `\t${dq(i)}`),
    ")",
    "",
    "func main() {",
    ...vars.map((v) => `\t${goName(v)} := ${dq(placeholder(v))}`),
    ...(body ? [`\tpayload, err := json.Marshal(${goLit(body, 1)})`, "\tif err != nil {", "\t\tpanic(err)", "\t}"] : []),
    `\treq, err := http.NewRequest(${dq(M)}, ${goUrl}, ${body ? "bytes.NewReader(payload)" : "nil"})`,
    "\tif err != nil {",
    "\t\tpanic(err)",
    "\t}",
    '\treq.Header.Set("Authorization", "Bearer "+os.Getenv("LANEWISE_KEY"))',
    ...(body ? ['\treq.Header.Set("Content-Type", "application/json")'] : []),
    ...(idem
      ? [
          "\tkey := make([]byte, 16)",
          "\tif _, err := rand.Read(key); err != nil {",
          "\t\tpanic(err)",
          "\t}",
          '\treq.Header.Set("Idempotency-Key", hex.EncodeToString(key))',
        ]
      : []),
    "\tres, err := http.DefaultClient.Do(req)",
    "\tif err != nil {",
    "\t\tpanic(err)",
    "\t}",
    "\tdefer res.Body.Close()",
    "\tdata, err := io.ReadAll(res.Body)",
    "\tif err != nil {",
    "\t\tpanic(err)",
    "\t}",
    "\tif res.StatusCode >= 300 {",
    '\t\tpanic(fmt.Sprintf("%s %s", res.Status, data))',
    "\t}",
    ...(kind === "json" ? ["\tfmt.Println(string(data))"] : []),
    ...(kind === "file" ? [`\tif err := os.WriteFile(${dq(file)}, data, 0o644); err != nil {`, "\t\tpanic(err)", "\t}"] : []),
    ...(kind === "none" ? ['\tfmt.Println("done:", res.Status)'] : []),
    "}",
  ].join("\n");

  // ---- Rust
  const rsUse = [...(body ? ["json"] : []), ...(kind === "json" ? ["Value"] : [])];
  const rsDeps = [
    'reqwest = { version = "0.12", features = ["blocking", "json"] }',
    ...(body || kind === "json" ? ['serde_json = "1"'] : []),
    ...(idem ? ['uuid = { version = "1", features = ["v4"] }'] : []),
  ];
  const rsChain = [
    `        .${M.toLowerCase()}(url)`,
    '        .bearer_auth(std::env::var("LANEWISE_KEY")?)',
    ...(idem ? ['        .header("Idempotency-Key", uuid::Uuid::new_v4().to_string())'] : []),
    ...(body ? [`        .json(&json!(${rsLit(body, 2)}))`] : []),
    "        .send()?",
    "        .error_for_status()?;",
  ];
  const rust = [
    "// Cargo.toml:",
    ...rsDeps.map((d) => `// ${d}`),
    ...(rsUse.length ? [`use serde_json::${rsUse.length > 1 ? `{${rsUse.join(", ")}}` : rsUse[0]};`] : []),
    "",
    `const BASE: &str = ${dq(base)};`,
    "",
    "fn main() -> Result<(), Box<dyn std::error::Error>> {",
    ...vars.map((v) => `    let ${v} = ${dq(placeholder(v))};`),
    `    let url = format!("{BASE}${e.path}${qs}");`,
    `    let res = reqwest::blocking::Client::new()`,
    ...rsChain,
    ...(kind === "json" ? ["    let body: Value = res.json()?;", '    println!("{body:#}");'] : []),
    ...(kind === "file" ? [`    std::fs::write(${dq(file)}, res.bytes()?)?;`] : []),
    ...(kind === "none" ? ['    println!("done: {}", res.status());'] : []),
    "    Ok(())",
    "}",
  ].join("\n");

  return { curl, node, python, php, ruby, go, rust };
}
