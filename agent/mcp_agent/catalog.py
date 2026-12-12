"""Resolve opaque browser endpoint IDs without putting server URLs in graph state."""

import json
import os
import re

from mcp_agent.policy import MCPPolicyError, validate_config

ID_PATTERN = re.compile(r"[A-Za-z0-9_-]{1,64}", re.ASCII)


def resolve_endpoints(state):
    # Legacy/raw configuration must never reach an adapter, even with unsafe
    # development mode enabled. Unsafe configuration is server-owned too.
    if "mcp_config" in state:
        raise MCPPolicyError()
    ids = state.get("mcp_endpoint_ids", [])
    if (
        not isinstance(ids, list)
        or len(ids) > 32
        or any(
            not isinstance(item, str) or not ID_PATTERN.fullmatch(item) for item in ids
        )
    ):
        raise MCPPolicyError()
    try:
        catalog = json.loads(os.environ.get("MCP_ENDPOINT_CATALOG", "{}"))
        if not isinstance(catalog, dict) or any(item not in catalog for item in ids):
            raise MCPPolicyError()
        return validate_config({item: catalog[item] for item in ids})
    except (ValueError, TypeError):
        raise MCPPolicyError() from None
