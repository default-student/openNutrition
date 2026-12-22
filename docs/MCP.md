# MCP: log food through an AI assistant

openNutrition answers the Model Context Protocol at `https://<your host>/api/mcp`, so an assistant
that speaks MCP (Claude Code, Claude Desktop, any client with Streamable HTTP and a request header)
can read your diary and log what you tell it: "I had two eggs and a slice of bread for breakfast".
It asks back when the amount or the meal is not clear, and marks what it had to estimate.

Nothing to install and no extra container: the address is part of the app. It is off for everyone
who has no token for it.

## Connect

1. **Settings → Data → API tokens → New token.** Switch on **Assistant: read diary** and, to let
   it log, **Assistant: log food**. Copy the token; it is shown once.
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

A token without "log food" is not even shown the last four. The tools reach the diary only:
not the account, the settings, body weight, supplements or photos.

## What it is

Stateless Streamable HTTP: `POST /api/mcp` with one JSON-RPC message (or a batch), a JSON answer,
no session id, no event stream (`GET` answers 405). Only a bearer token is accepted, never the
session cookie of a browser. There is no OAuth sign-in, so assistants that only connect that way
(the Claude and ChatGPT web apps) cannot use it yet; they would also need the server to be
reachable from the internet.
