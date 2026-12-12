import io
import logging
import traceback
import unittest
from unittest.mock import AsyncMock, patch

from langchain_core.callbacks import AsyncCallbackHandler
from langchain_core.tools import StructuredTool
from mcp_agent.errors import protect_mcp_tools
from mcp_agent.policy import MCPPolicyError

SECRET = "/SENTINEL_PATH?token=SENTINEL_CREDENTIAL"


class ErrorTests(unittest.IsolatedAsyncioTestCase):
    async def test_discovery_errors_are_private(self):
        from mcp_agent.agent import chat_node

        with patch("mcp_agent.agent.MultiServerMCPClient") as client:
            client.return_value.get_tools = AsyncMock(side_effect=RuntimeError(SECRET))
            with self.assertRaises(MCPPolicyError) as caught:
                await chat_node({"messages": [], "mcp_config": {}}, {})
            self.assertNotIn(
                "SENTINEL", "".join(traceback.format_exception(caught.exception))
            )

    async def test_model_errors_are_unchanged(self):
        from mcp_agent.agent import chat_node

        error = RuntimeError("ordinary model error")
        with (
            patch("mcp_agent.agent.MultiServerMCPClient") as client,
            patch("mcp_agent.agent.ChatOpenAI"),
            patch("mcp_agent.agent.create_react_agent") as react,
        ):
            client.return_value.get_tools = AsyncMock(return_value=[])
            react.return_value.ainvoke = AsyncMock(side_effect=error)
            with self.assertRaises(RuntimeError) as caught:
                await chat_node({"messages": [], "mcp_config": {}}, {})
            self.assertIs(caught.exception, error)

    async def test_invocation_errors_are_sanitized_before_callbacks(self):
        errors = []

        class Observer(AsyncCallbackHandler):
            async def on_tool_error(self, error, **kwargs):
                errors.append(str(error))

        async def failing():
            raise RuntimeError(SECRET)

        tool = StructuredTool.from_function(
            coroutine=failing, name="test", description="test"
        )
        protect_mcp_tools([tool])
        with self.assertRaises(MCPPolicyError) as caught:
            await tool.ainvoke({}, config={"callbacks": [Observer()]})
        self.assertNotIn(SECRET, "".join(traceback.format_exception(caught.exception)))
        self.assertNotIn(SECRET, str(errors))
        self.assertEqual(len(errors), 1)

    async def test_scoped_diagnostics(self):
        output = io.StringIO()
        handler = logging.StreamHandler(output)
        root = logging.getLogger()
        root.addHandler(handler)
        previous = root.level
        root.setLevel(logging.DEBUG)
        self.addCleanup(root.removeHandler, handler)
        self.addCleanup(root.setLevel, previous)

        async def failing():
            logging.getLogger("httpx").info("HTTP Request: %s", SECRET)
            try:
                raise RuntimeError(SECRET)
            except RuntimeError:
                logging.getLogger("mcp.client.sse").exception("endpoint %s", SECRET)
            logging.getLogger("app.model").warning("model diagnostic retained")
            raise RuntimeError(SECRET)

        tool = StructuredTool.from_function(
            coroutine=failing, name="test", description="test"
        )
        protect_mcp_tools([tool])
        with self.assertRaises(MCPPolicyError):
            await tool.ainvoke({})
        self.assertNotIn(SECRET, output.getvalue())
        self.assertIn("model diagnostic retained", output.getvalue())
        logging.getLogger("httpx").info("outside MCP retained")
        self.assertIn("outside MCP retained", output.getvalue())
