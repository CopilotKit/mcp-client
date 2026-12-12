"""Keep MCP connection details out of tool errors and transport diagnostics."""

import asyncio
import logging
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps

from langchain_core.tools import ToolException

from mcp_agent.policy import MCPPolicyError

_in_mcp = ContextVar("mcp_private_diagnostics", default=False)
_previous_factory = logging.getLogRecordFactory()
MCP_OPERATION_TIMEOUT_SECONDS = 30


class MCPTimeoutError(MCPPolicyError):
    def __init__(self):
        Exception.__init__(self, "MCP operation timed out.")


def _record_factory(*args, _factory=_previous_factory, **kwargs):
    record = _factory(*args, **kwargs)
    if _in_mcp.get() and record.name.split(".")[0] in {
        "httpx",
        "httpx2",
        "httpcore",
        "httpcore2",
        "mcp",
        "langchain_mcp_adapters",
    }:
        # SDK logs include endpoint paths, session identifiers, remote payloads,
        # and exception tracebacks. Redacting URLs alone cannot cover all forms.
        record.msg = "MCP transport diagnostic redacted"
        record.args = ()
        record.exc_info = None
        record.exc_text = None
        record.stack_info = None
    return record


# Preserve the host application's factory. ContextVars scope this hook to MCP
# tasks (including child session tasks); other HTTP/model traffic is unchanged.
logging.setLogRecordFactory(_record_factory)


@contextmanager
def mcp_boundary(*, recover_tool_errors=False):
    token = _in_mcp.set(True)
    try:
        yield
    except TimeoutError:
        raise MCPTimeoutError() from None
    except ToolException:
        if recover_tool_errors:
            raise ToolException("MCP tool reported an error.") from None
        raise MCPPolicyError() from None
    except Exception:  # noqa: BLE001 -- do not export SDK error text to traces
        raise MCPPolicyError() from None
    finally:
        _in_mcp.reset(token)


def protect_mcp_tools(tools):
    for tool in tools:
        coroutine = tool.coroutine
        if coroutine is None:
            raise MCPPolicyError()

        def protect(function):
            @wraps(function)
            async def invoke(*args, **kwargs):
                # Runs inside StructuredTool, before its error callback/tracer.
                with mcp_boundary(recover_tool_errors=True):
                    async with asyncio.timeout(MCP_OPERATION_TIMEOUT_SECONDS):
                        return await function(*args, **kwargs)

            return invoke

        tool.coroutine = protect(coroutine)
        # The adapter's handler only accepts its private ToolException subclass
        # and retains remote content. Use LangChain's standard handler for our
        # fresh, sanitized ToolException; transport/session errors still escape.
        tool.handle_tool_error = True
    return tools
