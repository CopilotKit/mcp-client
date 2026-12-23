"""Server-owned MCP policy. Never pass untrusted adapter options through."""

import asyncio
import ipaddress
import os
import socket
from urllib.parse import urlsplit

import httpx2 as httpx


class MCPPolicyError(Exception):
    def __init__(self):
        super().__init__("MCP configuration is not permitted by server policy.")


def public_ip(ip):
    return (
        ip.is_global
        and not ip.is_multicast
        and not ip.is_reserved
        and not getattr(ip, "sixtofour", None)
        and not getattr(ip, "teredo", None)
    )


def origin(url):
    try:
        if not isinstance(url, str) or any(ord(c) <= 32 for c in url) or "\\" in url:
            raise MCPPolicyError()
        parsed = urlsplit(url)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.fragment
        ):
            raise MCPPolicyError()
        host = parsed.hostname.encode("idna").decode("ascii").lower()
        if host.endswith(".") or "%" in host:
            raise MCPPolicyError()
        try:
            if not public_ip(ipaddress.ip_address(host)):
                raise MCPPolicyError()
        except ValueError:
            pass
        return (
            parsed.scheme,
            host,
            parsed.port
            if parsed.port is not None
            else (443 if parsed.scheme == "https" else 80),
        )
    except (ValueError, UnicodeError):
        raise MCPPolicyError() from None


def allowed_origins():
    result = set()
    for value in os.environ.get("MCP_ALLOWED_ORIGINS", "").split(","):
        value = value.strip()
        if value:
            parsed = urlsplit(value)
            if parsed.path not in {"", "/"} or parsed.query:
                raise MCPPolicyError()
            result.add(origin(value))
    return frozenset(result)


class PublicOriginTransport(httpx.AsyncBaseTransport):
    """Check every request, including SSE POST endpoints, and pin DNS results.

    The underlying transport sees only a validated numeric IP. Host and TLS SNI
    retain the original authority; no second hostname lookup can rebind it.
    """

    def __init__(self, allowed):
        self.allowed = allowed
        self.inner = httpx.AsyncHTTPTransport(retries=0)

    async def handle_async_request(self, request):
        scheme, host, port = origin(str(request.url))
        if (scheme, host, port) not in self.allowed:
            raise MCPPolicyError()
        try:
            addresses = await asyncio.get_running_loop().getaddrinfo(
                host, port, type=socket.SOCK_STREAM
            )
            ips = [ipaddress.ip_address(entry[4][0]) for entry in addresses]
            if not ips or any(not public_ip(ip) for ip in ips):
                raise MCPPolicyError()
            # Reconstruct, rather than mutate, so caller-controlled extensions
            # and Host cannot override the validated authority.
            pinned = httpx.Request(
                request.method,
                request.url.copy_with(host=str(ips[0])),
                headers=request.headers,
                stream=request.stream,
                extensions={
                    "timeout": request.extensions.get("timeout", {}),
                    "sni_hostname": host,
                },
            )
            pinned.headers["Host"] = request.url.netloc.decode("ascii")
            return await self.inner.handle_async_request(pinned)
        except Exception:  # noqa: BLE001 -- sanitize all transport errors
            # Transport errors can contain URLs, tokens, or remote response data.
            raise MCPPolicyError() from None

    async def aclose(self):
        await self.inner.aclose()


def client_factory(allowed):
    def create(headers=None, timeout=None, auth=None):
        return httpx.AsyncClient(
            headers=headers,
            timeout=timeout,
            auth=auth,
            transport=PublicOriginTransport(allowed),
            follow_redirects=False,
            max_redirects=0,
            trust_env=False,
        )

    return create


def validate_config(config):
    unsafe = os.environ.get("MCP_UNSAFE_ALLOW_LOCAL_CONFIG") == "true"
    if not isinstance(config, dict):
        raise MCPPolicyError()
    allowed = allowed_origins()
    result = {}
    for name, connection in config.items():
        if not isinstance(name, str) or not name or not isinstance(connection, dict):
            raise MCPPolicyError()
        transport = connection.get("transport")
        if transport == "stdio":
            if (
                not unsafe
                or set(connection) != {"transport", "command", "args"}
                or not isinstance(connection["command"], str)
                or not connection["command"]
                or not isinstance(connection["args"], list)
                or any(not isinstance(arg, str) for arg in connection["args"])
            ):
                raise MCPPolicyError()
            result[name] = {**connection, "args": list(connection["args"])}
        elif transport in {"sse", "streamable_http", "http"}:
            if set(connection) != {"transport", "url"}:
                raise MCPPolicyError()
            target = origin(connection["url"]) if not unsafe else None
            if not unsafe and target not in allowed:
                raise MCPPolicyError()
            result[name] = dict(connection)
            if not unsafe:
                result[name]["httpx_client_factory"] = client_factory(allowed)
        else:
            raise MCPPolicyError()
    return result
