# MCP: log food through an AI assistant

openNutrition answers the Model Context Protocol at `https://<your host>/api/mcp`, so an assistant
that speaks MCP (Claude Code, Claude Desktop, any client with Streamable HTTP and a request header)
can read your diary and log what you tell it: "I had two eggs and a slice of bread for breakfast".
It asks back when the amount or the meal is not clear, and marks what it had to estimate.

Nothing to install and no extra container: the address is part of the app. It is off for everyone
who has no token for it.

## Connect

1. **Settings → Data → API tokens → New token.** Switch on **Assistant: read diary** and, to let
   it log, **Assistant: log food**. For your own assistant that should do everything around the
   diary, switch on **Assistant: everything in the diary** instead (it includes the other two).
   Copy the token; it is shown once.
2. Give the assistant the address and the header `Authorization: Bearer on_…`. For Claude Code:

```bash
claude mcp add --transport http opennutrition https://food.example.org/api/mcp --header "Authorization: Bearer on_…"
```

or in a JSON config:

```json
{ "mcpServers": { "opennutrition": { "type": "http", "url": "https://food.example.org/api/mcp",
  "headers": { "Authorization": "Bearer on_…" } } } }
```

Revoke the token in the same place to end the connection.

## Tools

| Tool | Needs | What it does |
|---|---|---|
| `get_day` | read | A day's entries per meal, the total, the targets and what is left |
| `search_foods` | read | The food catalogue by name or brand; with `online` also Open Food Facts |
| `recent_foods` | read | What you logged lately, with the amount and meal last used |
| `log_food` | log | A catalogue food with an amount (g, ml or one of its portions) into a meal |
| `log_custom` | log | Anything else by name with kcal and macros for the whole portion (marked estimated) |
| `update_entry` | log | Another amount, meal, day or note for an entry |
| `delete_entry` | log | Remove an entry |

| `api_guide` | everything | The routes `api` can call and their bodies |
| `api` | everything | Any of the app's own routes around the diary: supplements, your own portions of a food, favourites, saved meals, recipes, body weight, measurements, targets, statistics |

A token is only shown the tools it may use. With **read** and **log** the tools reach the diary
only. **Everything in the diary** (`app:assistant`) adds `api`: instead of one tool per feature,
the assistant calls the same routes the app's screens use, as you, through
`POST /api/mcp`. The same token also works on those routes directly (`Authorization: Bearer on_…`),
for a script of your own.

What that scope reaches is a fixed list in `src/server/session.ts` (`assistantMayCall`): the diary,
foods, favourites, saved meals, recipes, supplements and the stack, intakes, body weight,
measurements, barcode lookups, your portions and targets, and read-only the profile, statistics
and openGym training. Everything else answers 403, and a route added later stays closed until it
is put on the list: sign-in, password, passkeys, sessions, tokens, settings, export, imports,
admin, push, the links to other apps and the photo analysis.

## What it is

Stateless Streamable HTTP: `POST /api/mcp` with one JSON-RPC message (or a batch), a JSON answer,
no session id, no event stream (`GET` answers 405). Only a bearer token is accepted, never the
session cookie of a browser. There is no OAuth sign-in, so assistants that only connect that way
(the Claude and ChatGPT web apps) cannot use it yet; they would also need the server to be
reachable from the internet.
