# CLAUDE.md

Instructions for AI assistants (Claude Code, Cursor, etc.) working on this codebase.

## What this project is

A Python MCP server (`grist_coder.py` for the business layer, `gristcoder/` for protocol and contracts) + custom widget (`widget.html`) that turns a Grist document into a complete business application via AI. Alongside them, `harness/` (7 vanilla-JS modules, ~2700 lines) runs an LLM agent inside the widget so the document can build itself without an external MCP client. Its LLM config comes from the pod via `GET /llm-config` — the key stays server-side.

**4-layer app architecture** (all buildable from this MCP):
1. **Data** — Grist tables + column formulas
2. **UI** — HTML/React artefacts + Grist pages
3. **Logic** — grist_apply, grist_sql, grist_upsert
4. **Integrations** — grist_webhooks → external services

**Philosophy**: implement only what is optimal, low complexity, and easy to add given what already exists.

## Setup and run

```bash
python -m venv .venv && source .venv/bin/activate  # or .venv\Scripts\activate on Windows
pip install -r requirements.txt
cp .env.example .env
uvicorn grist_coder:app --port 8742 --reload
pytest -q            # needs Node for the JS/Python contract parity test
```

Or with Docker: `docker compose up -d`

## Code structure

| Path | Role |
|------|------|
| `gristcoder/protocole.py` | MCP protocol on the official SDK (`mcp` 2.x): `/mcp` entry, auth guard, tool/resource/prompt translation, `isError` + `structuredContent`, wizard cards asked in the client (elicitation) |
| `gristcoder/contrats.py` | Wizard field contract (Python mirror of `harness/wizard-contrat.js`) |
| `gristcoder/elicitation.py` | A wizard card as elicitation rounds (conditional fields → successive rounds) |
| `grist_coder.py` | Business layer: tools, sessions, Grist helpers, widget routes (~9300 lines) |
| `harness/wizard-contrat.js` | Reference implementation of the wizard field contract (widget + harness) |

`grist_coder.py` key sections, in order:

| Section | Role |
|---------|------|
| Module docstring | Version, auth model, tool count |
| `SERVER_INSTRUCTIONS` | System prompt sent to LLM on `initialize` |
| `SessionCtx` / `UserRegistry` | In-memory session store, keyed by `uid:{grist_user_id}` |
| SSE helpers (`_push`, `_notify_resource`) | Server-Sent Events fan-out to widget clients |
| Grist HTTP helpers (`grist_get/post/patch/put/delete`) | Wrappers for Grist REST API |
| `TOOLS` list | MCP tool definitions (38 tools) |
| `PROMPTS` list + `_prompt_messages()` | MCP prompts |
| `STATIC_RESOURCES` / `RESOURCE_TEMPLATES` | MCP resources + inline docs |
| `call_tool()` | Tool dispatch logic |
| FastAPI routes | `/evenements` (widget event stream), `/register`, `/wizard/{token}`, `/webhook-receive/{docId}`, `/health`, `/` |
| End of file | `app = aiguiller(...)` : `/mcp` → SDK, everything else → FastAPI |

## Extension rules

- **Split along the seams, not by size.** Protocol concerns go in `gristcoder/protocole.py`,
  contracts in `gristcoder/contrats.py`. A new cross-cutting module goes in `gristcoder/`
  and receives the business module as a parameter (no circular import). `grist_coder.py`
  stays the business layer until a seam justifies moving a part out.
- **Never re-implement the MCP protocol by hand.** Versions, `server/discover`, sessions,
  `requestState` sealing are the SDK's job. Pin the major version (`mcp>=2.4,<3`).
- **Wizard contract changes** go in BOTH `harness/wizard-contrat.js` and
  `gristcoder/contrats.py`; `tests/test_wizard_contrat.py` runs the same cases in Node
  and Python and checks every advertised list matches.
- **New tool**: add entry to `TOOLS[]` + handle in `call_tool()`. Return `{"error": ...}`
  on failure — the protocol layer turns it into `isError: true`. Give it a title and its
  read/write/destructive hints in `OUTILS_META` (protocole.py) — `tests/test_protocole.py` fails
  for a tool without them. Required arguments are checked by the protocol layer from `inputSchema`.
- **New prompt**: add entry to `PROMPTS[]` + handle in `_prompt_messages()`
- **New resource**: add entry to `STATIC_RESOURCES[]` + handle in `_read_resource()`
- **New HTTP helper**: add `async def grist_X(ctx, path, ...)` next to existing helpers

## Appearance (design system)

- **The widget follows the shared design system** (variables `--kit-*`, contract kit-theme/0.1, "maison" pack). Its
  sheet `theme/maison.css` (colours light/dark, shape, fonts) is a copy of the reference, served by `/theme/{file}`;
  the widget maps its own names (`--bg`, `--text`, `--accent`…) onto `--kit-*`. **No hard-coded colour** in the
  widget's `<style>` and no text under 14px: `tests/test_theme.py` checks both.
- **Mode follows Grist**: the plugin API sets `color-scheme` on `<html>`; the widget turns it into `data-mode`.
- **Artefacts get the variables in clear** in the floor (`BASE_KIT_CLAIR`, `BASE_KIT_SOMBRE`), never a pod address.
  The agent is told to write `var(--kit-…)`; DSFR only when asked for (State sites).

## Showcase and agent-facing files (`site/`)

- `node site/generate.mjs` writes everything under `docs/` (GitHub Pages) from `site/vitrine.json` and the code:
  the showcase for people (`index.html`, `en/index.html`), `llms.txt` per language for visiting LLMs, `SKILL.md`
  for MCP clients and `fiche-capacites.json` (contract fiche-capacites-0.1). The README stays the developer document.
  Never edit the generated files by hand; `node --test site/generate.test.mjs` checks them.
- Tool counts, versions and the tool list are read from `grist_coder.py` and `OUTILS_META`. A new tool must also be
  classified under one verb in `vitrine.json` (`capacites.verbes`), or the test fails.
- The page follows the house design system and the hub rules: impersonal tone (no tu/vous), no em dash, no emoji,
  no link to another project that the hub does not document, French and English with the same structure.
- `site/seo.mjs` is the shared hub file (same in every repository): do not modify it here. Keep
  `site/seo.json` descriptions equal to `vitrine.json` `description`.
- Screenshots: same frame for all (1120 x 700 window, scale 2), taken from the real widget.

## Auth model

Identity is based on `uid:{grist_user_id}` — stable numeric ID shared between widget and Claude Desktop sessions.
`gristcoder/protocole.Garde` authenticates every `/mcp` request (same checks as before:
rate limit, Bearer, `X-App-Token`, owner lock, `gc-` scope) and stores the identity in
`scope["gristcoder"]`; handlers read it back from `ctx.request`. Do not rely on a context
variable set in the middleware: the SDK may run handlers in another task.

- **Widget**: `grist.docApi.getAccessToken()` → `POST /register` → session token
- **Claude Desktop**: `Authorization: Bearer <grist_key>` → `GET /api/profile/user` → same uid namespace

## MCP protocol (learned the hard way)

- **The widget and the harness are MCP clients too.** They call `/mcp` only through
  `mcpRequete()` (widget.html), in 2026-07-28 stateless form: headers
  `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name` (tool name or resource URI) and the
  same in `params._meta`. A raw JSON-RPC POST gets `Missing session ID`; a header that
  does not match the body gets `-32020`.
- **The widget event stream is `/evenements`, not `/mcp`.** `GET /mcp?token=` is still
  routed there for widgets opened before the upgrade.
- **Wizard surface order:** open widget → elicitation in the MCP client (if it declares
  it) → `sans_widget` error. On 2026-07-28 a card is an `input_required` result, the
  client calls the tool again with answers and the sealed state; older clients get a
  direct `elicitation/create`. Validate the card BEFORE choosing the surface.
- **A long call must keep its stream alive.** A wizard card waiting for an answer or `wait_for_chat`
  sends no byte for minutes; a proxy or ingress that cuts silent connections closes the stream and the
  client reports `MCP error -32000: Connection closed`. The SDK pings 2026-07-28 streams by itself;
  for older clients `protocole._avec_battement` sends a progress notification (or a debug log when no
  progress token) every `GRIST_CODER_BATTEMENT_S` seconds (15). `tests/test_protocole.py` checks it.
- **Sampling is deprecated in 2026-07-28.** `subagent_call` runs in fallback mode
  (role prompt returned to the calling model); do not build on sampling.
- **`requestState` key:** set `GRIST_CODER_STATE_KEY` (≥ 32 chars) when several
  replicas serve the same pod, otherwise a pending card answered on another replica
  is rejected and asked again.

## Publishing rules (learned the hard way)

- **Never write the script closing sequence literally** in `widget.html` or in any
  artefact — even inside a comment. The HTML parser ends the script element as soon
  as it sees it, truncating everything after. Write `'<' + '/script>'`.
- **A published artefact must not reference the pod** (`/ai-proxy`, `/llm-proxy`,
  `/webhook-receive`, its URL). `artefact_publish` refuses it — the widget would die
  with the server.
- **npm imports are bundled at publish time** (esbuild, no Node). JSX is fine inside a
  `html` artefact. A screen-blank preview is expected for artefacts with imports —
  the browser does not resolve them.
- **JSX source cannot be written server-side** on WAF-protected instances: bare HTML
  tags trigger a 403 and escaping does not help. Write through `canvas_write` with an
  open widget, or use `h(...)` / `React.createElement`.
- **Meta tables** (`_grist_Views*`): `grist_apply` with `UpdateRecord`, never REST
  PATCH — and `customView` is a JSON **string**, not an object, or the document
  becomes unopenable.
- **canvas_write returns render errors** when a widget is open on that document —
  exceptions with line numbers, failed resources, and whether anything was rendered
  at all. Read them before declaring success; `session_info` returns the last one.
- **After deploying a change to `widget.html`, a real page reload is required.**
  The widget reconnects and re-registers by itself after a pod restart, which looks
  like it picked up the new code — it did not.
- **Session routing is per call**: pass `token=` to every tool when several documents
  are open. `session_select` only pins a default for one connection.

## Grist meta and auth — traps that cost a document

- **A JSON-string meta field passed as an object bricks the document.** `widgetOptions`,
  `options`, `layoutSpec`, `customView`, `filter`, `rules` are stored by Grist as *strings
  containing JSON*. Hand it an object and it crosses the Python sandbox, comes back as
  `{'choices': [...]}` — `repr()`, single quotes — and the frontend can no longer parse it:
  the document stops opening, with `Cannot read properties of undefined`. The real clue is
  the *first* error of the cascade, `Expected property name … at position 1`.
  `_normalise_json_meta` now serialises these on the way in, and pre-flight refuses a
  string that opens like JSON without being JSON. Repair path: `UpdateRecord` on
  `_grist_Tables_column` with a properly encoded string.
- **Never send an `accessToken` when the session holds an API key.** Grist trusts the
  query token and rejects on expiry, even with a valid key in the header. When the document
  is unopenable there is no browser to mint a fresh token, so *every* tool returns 401 —
  including the ones needed to repair it. `_aq()` returns `{}` when `ctx.grist_key` is set.
- **Surface the Grist error body.** `raise_for_status()` throws away the explanation;
  use `_leve_si_erreur(r)`. Without it every failure looks the same and an agent told
  "500 is transient, retry" will retry a permanent error until its budget is gone.
- **Identity comes from Grist, never from the request.** `/register` once took the
  uid from `body.userId` and never checked the token with Grist: any non-empty string
  passed, and a collaborator could impersonate the pod owner. The uid is now read
  from an access token *only after* Grist accepted it (`_identite_widget`), on an
  allowlisted site (`_site_verifie`) — a site supplied by the client would answer
  whatever uid it likes. A Grist access token is presented as `?auth=`, not as a
  Bearer; its payload is `{userId, docId}`, valid 15 minutes. Grist does not bind it
  to the requested document: a 200 proves the identity, not the document.
- **`APP_AUTH_TOKEN` is a filter, not a secret.** It sits in the widget URL of every
  document that embeds the widget. Never let anything rely on it alone.
- **A `gc-` token acts on its own document only** (`_portee_session`). Anything that
  widens its reach — listing the account's sessions, lending the pod's keys — must
  check the scope first.
- **`RemoveTable` cascades to views.** Deleting the tables of an app also removes their
  raw views *and* the pages holding sections on them — convenient for cleanup, surprising
  if unexpected.

## Common errors

| Error | Cause | Fix |
|-------|-------|-----|
| `401` on widget | Expired access token | Widget auto-refreshes at 80% TTL |
| `401` on Claude Desktop | Wrong/missing Grist API key | Check `Authorization: Bearer` in config |
| `403` on webhook create | accessToken insufficient | Use `grist_webhooks` via MCP with owner API key |
| `Fragment introuvable` | `old_str` not exact in canvas_patch | Call `canvas_read()` first |
| No sessions | Widget not loaded | Open widget in Grist and wait for registration |
| `Missing session ID` on `/mcp` | Raw JSON-RPC without protocol headers | Use `mcpRequete()` (widget) or a real MCP client |
| `-32020 header does not match` | `Mcp-Method` / `Mcp-Name` differ from the body | Set them from the same method/name/uri |
