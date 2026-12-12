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

The agent starts with no MCP servers. Browser configuration is untrusted and is
validated on the agent before the adapter is created. Deployed agents reject
stdio and accept SSE or streamable HTTP only for exact origins in the agent-side
`MCP_ALLOWED_ORIGINS` environment variable, for example
`https://mcp.example.com,https://tools.example.com:8443`. No wildcards, paths,
credentials, or private addresses are allowed. An empty allowlist permits no
remote connections. The UI cannot change this policy.

Every remote request, including SSE-discovered message endpoints, is checked.
DNS answers must all be public; the connection uses a validated numeric address
with the original Host and TLS server name. Redirect following and environment
proxies are disabled. Keep approved origins under operator control: allowing an
origin trusts its MCP tools and all paths at that origin. Network egress controls
remain useful defense in depth for unusual routing environments.

For trusted local development only, set `MCP_UNSAFE_ALLOW_LOCAL_CONFIG=true` on
the **agent** to permit arbitrary stdio commands and local remote endpoints.
This flag defaults off and must never be set on a shared or deployed agent.
The standard UI keeps local command selection disabled; local developers can
supply stdio configuration directly to their local agent. Existing stored browser
configuration still goes through the agent policy. No `NEXT_PUBLIC_` flag grants
permissions.

Run policy regressions with `cd agent && python -m unittest discover -s tests`.
