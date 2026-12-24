# demo-store-mcp

A fake electronics store (laptops, screens, phones, accessories; prices in EGP) served as an
**MCP server over Streamable HTTP**, for Phase 7 acceptance of the Fonex Omni AI Agent. It has the
same shape as a real store adapter — seven tools with behaviour contracts written for an AI agent —
but every brand (Nova, Orion, Vexa, Lumio, Arcus), product, order, mobile (`0100 000 0xxx`) and
email (`@example.com`) is invented. State is in memory and resets on restart or `POST /test/reset`.

## Tools

| Tool | What it does |
|---|---|
| `check_items` | live price + stock for 1–5 SKUs (more than 5 is an error) |
| `find_order` | status, items, total, tracking — needs order number + the mobile on the order |
| `cancel_order` | two calls: `customer_confirmed=false` (read back) → `true` after an explicit yes; refused when shipped/delivered, paid online, or already canceled |
| `get_payment_link` | fresh link for an unpaid online order, max 3 per order |
| `send_email_code` / `verify_email_code` | 6-digit email-ownership code (10 min, 5 tries, 3 sends per 10 min), bound to email + mobile |
| `place_order` | step 1 `quote_only=true` → exact lines, delivery fee, grand total, `quote_id`; step 2 `quote_only=false` + `quote_id` → guest order (online orders get a payment link). Needs a verified email |

Business outcomes come back as structured results with `status` (and `reason` on refusals);
malformed calls come back as tool errors. Results never contain a customer name or address, and a
failed order check never says whether the order number or the mobile was wrong.

## Run

```powershell
cd demo-store-mcp
uv venv --python 3.12 .venv
uv pip install --python .venv\Scripts\python.exe -e ".[dev]"
$env:DEMO_STORE_TOKEN = "change-me"      # optional; without it the endpoint is open
$env:DEMO_STORE_HOST  = "0.0.0.0"        # default 127.0.0.1; use 0.0.0.0 to reach it from Docker
.venv\Scripts\demo-store-mcp.exe         # http://<host>:8765/mcp
```

| Variable | Default | Meaning |
|---|---|---|
| `DEMO_STORE_HOST` | `127.0.0.1` | bind address |
| `DEMO_STORE_PORT` | `8765` | port |
| `DEMO_STORE_TOKEN` | unset | require `Authorization: Bearer <token>` on everything except `/health` |
| `DEMO_STORE_TEST_ENDPOINTS` | `1` | `0` hides `/test/*` |
| `DEMO_STORE_ALLOWED_HOSTS` | unset | comma list of Host values (e.g. `host.docker.internal:*`) to keep DNS-rebinding protection on a non-local bind |

On `127.0.0.1` the SDK's localhost-only Host check is on. On any other bind address it is off
unless `DEMO_STORE_ALLOWED_HOSTS` is set — the bearer token is then the guard.

HTTP endpoints besides `/mcp`:
- `GET /health` — no token needed.
- `GET /test/email-codes?email=a@example.com` — the last code sent to that email (the fake inbox).
  Codes are also logged (`demo_store_mcp.outbox`).
- `POST /test/reset` — back to the seed (catalogue, 7 orders, no codes, no quotes).

## Point a Fonex Omni MCP connection at it

Agentic AI → MCPs → New: type **External**, transport **Streamable HTTP**, URL
`http://<host>:8765/mcp` (from the omni-ai container use `http://host.docker.internal:8765/mcp`
and start the server with `DEMO_STORE_HOST=0.0.0.0`), header `Authorization` =
`Bearer <DEMO_STORE_TOKEN>` (Secure String). **Sync Tools** should list the seven tools above.

## Knowledge Base file

`products.csv` (40 rows, UTF-8) is the catalogue snapshot for a Smart Search **File** source.
Suggested column roles:

| Role | Columns |
|---|---|
| Search | `search_text` (English + Arabic name, brand, category, specs) |
| Match | `brand`, `category`, `cpu`, `ram_gb`, `storage_type`, `in_stock` |
| Range | `price_egp`, `screen_inches` |
| Readonly | `sku`, `name_en`, `name_ar`, `storage_gb`, `gpu`, `refresh_hz`, `warranty_months`, `product_url` |

Two rows deliberately differ from the live store (`OR-LT-201` price, `VX-PH-323` stock) so the
acceptance run proves the agent quotes `check_items`, not the CSV. Regenerate after changing the
seed: `.venv\Scripts\demo-store-export-csv.exe` (a test fails if the file drifts).

## Acceptance

`scenarios.md` — 30 scenarios (Arabic, Franco-Arabic, English) with expected tool calls and
outcomes: price, stock, budget/spec search, order status, cancel, payment link, ordering with
email verification, handover, out-of-scope and prompt injection.

## Checks

```powershell
.venv\Scripts\ruff.exe check .
.venv\Scripts\ruff.exe format --check .
.venv\Scripts\mypy.exe
.venv\Scripts\python.exe -m pytest -q
```

Tests drive every tool through the SDK's in-process client (`mcp.Client(server)`), plus the ASGI
app (bearer token, test endpoints) and one real Streamable HTTP round trip over uvicorn.
