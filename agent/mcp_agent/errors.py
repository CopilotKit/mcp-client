"""Keep MCP connection details out of tool errors and transport diagnostics."""

import logging
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps

from mcp_agent.policy import MCPPolicyError

_in_mcp = ContextVar("mcp_private_diagnostics", default=False)
_previous_factory = logging.getLogRecordFactory()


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
def mcp_boundary():
    token = _in_mcp.set(True)
    try:
        yield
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
                with mcp_boundary():
                    return await function(*args, **kwargs)

            return invoke

        tool.coroutine = protect(coroutine)
    return tools
