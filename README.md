https://github.com/user-attachments/assets/364b6705-14d4-4e6d-bea7-fb9f12664fab


# Getting Started

## Set Up Environment Variables:

```sh
touch .env
```

Add the following inside `.env` at the root:

```sh
LANGSMITH_API_KEY=lsv2_...
OPENAI_API_KEY=sk-...
```

Next, create another `.env` file inside the `agent` folder:

```sh
cd agent
touch .env
```

Add the following inside `agent/.env`:

```sh
OPENAI_API_KEY=sk-...
LANGSMITH_API_KEY=lsv2_...
```

## Set Up Poetry:

The agent needs Python 3.11 or 3.12 (the `langgraph dev` server needs Python 3.11 or newer). We test with Python 3.12.

Poetry is used for dependency management in the agent service. To install Poetry, run:

```sh
pip install poetry
```

To verify the installation, run:

```sh
poetry --version
```

Then tell Poetry to use Python 3.12 and install the agent:

```sh
cd agent
poetry env use python3.12
poetry install
```

## Development

We recommend running the **frontend and agent separately** in different terminals to debug errors and logs:

```bash
# Terminal 1 - Frontend
pnpm run dev-frontend

# Terminal 2 - Agent
pnpm run dev-agent
```

Alternatively, you can run both services together with:

```bash
pnpm run dev
```

Then, open [http://localhost:3000](http://localhost:3000) in your browser.

## Architecture

The codebase is split into two main parts:

1. `/agent` **folder** – A LangGraph agent that connects to MCP servers and calls their tools.
2. `/app` **folder** – A frontend application using CopilotKit for UI and state synchronization.

## Server MCP policy

The browser selects opaque endpoint IDs. It cannot supply commands, transports,
URLs, or connection options. The agent resolves IDs from the server-only
`MCP_ENDPOINT_CATALOG` JSON environment variable. For example:

```json
{"search": {"transport": "sse", "url": "https://mcp.example.com/events"}}
```

Set `MCP_ALLOWED_ORIGINS=https://mcp.example.com` on the agent. Origins must match
exactly, including scheme and port. The default empty allowlist permits no remote
connections. Configure `MCP_PUBLIC_ENDPOINT_IDS=["search"]` on the frontend
server to offer that ID. This public list contains only IDs, never URLs or secrets.
Keep endpoint tokens in the agent catalog only. Never place them in browser
storage, public environment variables, endpoint IDs, or tool descriptions.

The agent starts with no selected tools. Unknown IDs and raw legacy configuration
fail closed. The runtime whitelists graph-bound state before invoking LangGraph;
the graph schema and outputs contain endpoint IDs rather than connection data.
The UI quarantines legacy saved URLs, local commands, and unavailable IDs and
explains how to replace them. The public ID list is only a UI aid: the agent
catalog and transport validation remain authoritative.

Select up to 32 endpoints at once. Settings shows the current count and refuses
a 33rd selection without changing the current selection. Deselect an endpoint
to choose a replacement. When restoring more than 32 valid saved IDs, settings
retains the first 32 in saved order, explains how many were left unselected, and
saves the bounded selection. The catalog may offer more than 32 choices.

While catalog validation is pending or fails, settings preserves saved endpoint
IDs and existing agent endpoint state. API-key saving and endpoint edits stay
disabled until validation succeeds. The failure notice offers a catalog retry;
a successful retry applies the same restore, migration and overflow rules.
The form retains that validated selection across runtime discovery. If CopilotKit
replaces a provisional agent, the form applies the latest validated configuration
to the live agent without rereading unvalidated storage or repeating matching
state writes. Endpoint edits and reconciliation keep the last saved API key;
typing a key only changes a draft until you explicitly select Save API key.

Remote SSE and streamable HTTP connections require public addresses. Every
request, including SSE-discovered endpoints, checks all DNS answers, then connects
to a validated numeric address with the original Host and TLS server name.
Credential-bearing authorities, private destinations, environment proxies and all
redirects are blocked. Both HTTPX redirect following and the MCP SDK redirect
budget are disabled. Approved origins trust all their paths and tools; maintain
operator control and network egress restrictions for unusual routing environments.

Discovery and each MCP tool call have a 30-second overall deadline, including
session startup, stream reads and cleanup. Timeout failures are sanitized. MCP
isError responses remain recoverable with generic messages. Connection errors and
transport diagnostics cannot expose catalog URLs through standard error logging.

For trusted local development only, set `MCP_UNSAFE_ALLOW_LOCAL_CONFIG=true` on
the agent. Then its server-owned catalog may include arbitrary stdio commands or
local HTTP endpoints. This flag defaults off and must never be enabled on shared
or deployed infrastructure. Browser configuration still contains IDs only.

Use fresh agent threads after rollout. This change prevents new endpoint values
from entering state; it cannot erase endpoint values captured by older versions
in historical checkpoints, browser storage, or external telemetry. Review those
records separately under the operator’s retention policy. Browser migration does
not resend old endpoint values.

Run regressions with `cd agent && python -m unittest discover -s tests` and
`pnpm test` from the repository root. The frontend test command runs both
selection-helper regressions and the rendered settings form tests.


## Python dependency verification

`agent/poetry.lock` matches the current `agent/pyproject.toml`; verify it with
`poetry check --lock` from the agent directory. The tracked `agent/uv.lock` is
stale boilerplate from the initial commit: it names `sample-agent`, requires
Python >=3.13, and contains none of this agent’s runtime dependencies. It is not
a valid dependency lock for `mcp_agent`, and `uv lock --check` reports it stale.
Use the Poetry lock for dependency verification; no tests rely on this uv lock.

Python 3.12 verification uses an exported Poetry requirements file and installs
with version pins and required artifact hashes. Python 3.13 is outside Poetry’s
declared >=3.11,<3.13 range. Its test run is a compatibility check using the same
Poetry-recorded versions and artifact hashes, not a claim of native Poetry-locked
Python 3.13 support. The legacy uv lock remains unchanged in this compatibility fix.

## MCP 2 agent migration

The agent uses MCP 2.4.1, LangGraph API 0.20.7, SDK 0.4.17, and LangSmith 0.16.12.
These dependencies use meteorjson 3.13.0 instead of orjson.
The local `mcp_tools.py` bridge replaces `langchain-mcp-adapters`, whose current release requires MCP 1.x.
The bridge supports stdio, SSE, and Streamable HTTP, with a fresh session for each tool call.
The math server uses the SDK's `MCPServer`. The separate FastMCP package is not needed.

Python support stays `>=3.11,<3.13`.

The new local LangGraph server uses `.langgraph_api/core.sqlite`.
It does not read the old `.langgraph_*.pckl` files, so local threads, runs, and store items start empty.
Keep the old files if you need them for reference.

Run the agent tests from `agent/`:

```sh
poetry install
poetry run python -m unittest discover -s tests -p 'test_*roundtrip.py'
poetry run python -m unittest discover -s tests -p test_mcp_tools.py
```

The round-trip test starts the real LangGraph agent, a local model stub, and the math MCP server.
It checks two turns with real tool results. The transport test also starts real SSE and Streamable HTTP servers.
No paid API key is needed. Local MCP access is enabled only in the test subprocess.
