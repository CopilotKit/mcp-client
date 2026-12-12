import asyncio
import json
import os
import unittest
from unittest.mock import AsyncMock, patch

from langchain_core.callbacks import AsyncCallbackHandler
from mcp_agent.catalog import resolve_endpoints
from mcp_agent.policy import MCPPolicyError


class CatalogTests(unittest.IsolatedAsyncioTestCase):
    async def test_graph_capture_contains_ids_not_server_endpoints(self):
        from mcp_agent.agent import graph

        endpoint = "https://example.com/SENTINEL_PATH?token=SENTINEL_SECRET"
        captures = []

        class Capture(AsyncCallbackHandler):
            async def on_chain_start(self, serialized, inputs, **kwargs):
                captures.append(str(inputs))

            async def on_chain_end(self, outputs, **kwargs):
                captures.append(str(outputs))

        with (
            patch.dict(
                os.environ,
                {
                    "MCP_ENDPOINT_CATALOG": json.dumps(
                        {"approved": {"transport": "sse", "url": endpoint}}
                    ),
                    "MCP_ALLOWED_ORIGINS": "https://example.com",
                },
                clear=True,
            ),
            patch("mcp_agent.agent.MultiServerMCPClient") as client,
            patch("mcp_agent.agent.ChatOpenAI"),
            patch("mcp_agent.agent.create_react_agent") as react,
            patch("mcp_agent.agent.copilotkit_exit", AsyncMock()),
        ):
            client.return_value.get_tools = AsyncMock(return_value=[])
            react.return_value.ainvoke = AsyncMock(return_value={"messages": []})
            result = await graph.ainvoke(
                {"messages": [], "mcp_endpoint_ids": ["approved"]},
                config={"callbacks": [Capture()]},
            )
            self.assertEqual(client.call_args.args[0]["approved"]["url"], endpoint)
            self.assertEqual(result["mcp_endpoint_ids"], ["approved"])
            self.assertTrue(captures)
            self.assertNotIn("SENTINEL", str(captures) + str(result))

    async def test_discovery_has_production_deadline(self):
        from mcp_agent.agent import chat_node

        async def hang():
            await asyncio.Event().wait()

        with (
            patch("mcp_agent.agent.MultiServerMCPClient") as client,
            patch("mcp_agent.agent.MCP_OPERATION_TIMEOUT_SECONDS", 0.01),
        ):
            client.return_value.get_tools = hang
            with self.assertRaises(MCPPolicyError):
                await chat_node({"messages": [], "mcp_endpoint_ids": []}, {})

    async def test_raw_and_unknown_selection_fails_closed(self):
        for state in (
            {"mcp_config": {}},
            {"mcp_endpoint_ids": ["https://example.com/private?key=secret"]},
            {"mcp_endpoint_ids": ["unknown"]},
        ):
            with self.subTest(state=state), self.assertRaises(MCPPolicyError):
                resolve_endpoints(state)
