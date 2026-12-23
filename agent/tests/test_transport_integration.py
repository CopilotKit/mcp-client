"""Real local TLS sockets; only address classification is relaxed for fixtures."""

import asyncio
import datetime
import io
import json
import logging
import socket
import ssl
import tempfile
import traceback
import unittest
from contextlib import suppress
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx2 as httpx
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
from mcp_agent.mcp_tools import convert_mcp_tool_to_langchain_tool
from mcp.types import Tool
from mcp_agent.errors import MCPTimeoutError, protect_mcp_tools
from mcp_agent.policy import MCPPolicyError, client_factory, origin

SECRET = "/SENTINEL_PATH?token=SENTINEL_CREDENTIAL"


class SocketTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "allowed.test")])
        now = datetime.datetime.now(datetime.UTC)
        cert = (
            x509.CertificateBuilder()
            .subject_name(name)
            .issuer_name(name)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(days=1))
            .not_valid_after(now + datetime.timedelta(days=1))
            .add_extension(
                x509.SubjectAlternativeName([x509.DNSName("allowed.test")]),
                critical=False,
            )
            .sign(key, hashes.SHA256())
        )
        cert_path = Path(self.directory.name) / "cert.pem"
        key_path = Path(self.directory.name) / "key.pem"
        cert_path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
        key_path.write_bytes(
            key.private_bytes(
                serialization.Encoding.PEM,
                serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption(),
            )
        )
        self.server_ssl = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.server_ssl.load_cert_chain(cert_path, key_path)
        self.server_names = []
        self.server_ssl.set_servername_callback(
            lambda socket, name, context: self.server_names.append(name)
        )
        self.client_ssl = ssl.create_default_context(cafile=str(cert_path))
        self.requests = []
        self.mode = "ok"
        loop = asyncio.get_running_loop()
        previous = loop.get_exception_handler()

        def expected_tls_disconnect(loop, context):
            if not isinstance(context.get("exception"), ConnectionResetError):
                loop.default_exception_handler(context)

        loop.set_exception_handler(expected_tls_disconnect)
        self.addCleanup(loop.set_exception_handler, previous)

    async def serve(self, reader, writer):
        try:
            request = await reader.readuntil(b"\r\n\r\n")
            self.requests.append(request)
            if self.mode == "redirect":
                response = (
                    b"HTTP/1.1 302 Found\r\nLocation: https://foreign.invalid"
                    + SECRET.encode()
                    + b"\r\nContent-Length: 0\r\n\r\n"
                )
            elif self.mode == "same-origin-redirect":
                response = b"HTTP/1.1 307 Temporary Redirect\r\nLocation: /redirected\r\nContent-Length: 0\r\n\r\n"
            elif self.mode == "broken":
                response = b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: 999\r\n\r\nevent: endpoint\ndata: /messages\n\npartial"
            elif self.mode == "sse":
                body = (
                    b"event: endpoint\ndata: https://foreign.invalid"
                    + SECRET.encode()
                    + b"\n\n"
                )
                response = (
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: "
                    + str(len(body)).encode()
                    + b"\r\n\r\n"
                    + body
                )
            elif self.mode == "status":
                response = b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n"
            else:
                response = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"
            writer.write(response)
            await writer.drain()
        finally:
            writer.close()
            with suppress(ConnectionError):
                await writer.wait_closed()

    async def start_fixture(self, host="127.0.0.1"):
        server = await asyncio.start_server(self.serve, host, 0, ssl=self.server_ssl)
        self.addAsyncCleanup(server.wait_closed)
        self.addCleanup(server.close)
        port = server.sockets[0].getsockname()[1]
        self.url = f"https://allowed.test:{port}"
        loop = asyncio.get_running_loop()
        family = socket.AF_INET6 if ":" in host else socket.AF_INET
        dns = patch.object(
            loop,
            "getaddrinfo",
            AsyncMock(return_value=[(family, socket.SOCK_STREAM, 6, "", (host, port))]),
        )
        dns.start()
        self.addCleanup(dns.stop)
        # Public IP rejection is separately tested without this fixture override.
        classifier = patch("mcp_agent.policy.public_ip", return_value=True)
        classifier.start()
        self.addCleanup(classifier.stop)

    def factory(self, headers=None, timeout=None, auth=None):
        client = client_factory(
            {origin(self.url), origin(self.url.replace("allowed.test", "wrong.test"))}
        )(headers=headers, timeout=timeout, auth=auth)
        client._transport.inner = httpx.AsyncHTTPTransport(verify=self.client_ssl)
        return client

    async def test_tls_hostname_and_proxy_isolation(self):
        await self.start_fixture()
        with patch.dict(
            "os.environ",
            {"HTTPS_PROXY": "http://127.0.0.1:1", "ALL_PROXY": "http://127.0.0.1:1"},
        ):
            async with self.factory() as client:
                response = await client.get(self.url + SECRET)
                self.assertEqual(response.text, "ok")
        self.assertIn(b"Host: allowed.test:", self.requests[0])
        async with self.factory() as client:
            with self.assertRaises(MCPPolicyError):
                await client.get(
                    self.url.replace("allowed.test", "wrong.test") + SECRET
                )

    async def test_ipv6_tls(self):
        try:
            await self.start_fixture("::1")
        except OSError as error:
            self.skipTest(f"IPv6 unavailable: {error}")
        async with self.factory() as client:
            self.assertEqual((await client.get(self.url)).text, "ok")

    async def test_redirect_not_followed(self):
        await self.start_fixture()
        self.mode = "redirect"
        async with self.factory() as client:
            response = await client.get(self.url + SECRET)
            self.assertEqual(response.status_code, 302)
        self.assertEqual(len(self.requests), 1)

    async def test_sdk_same_origin_redirect_not_followed(self):
        await self.start_fixture()
        self.mode = "same-origin-redirect"
        tool = convert_mcp_tool_to_langchain_tool(
            None,
            Tool(name="probe", inputSchema={"type": "object", "properties": {}}),
            connection={
                "transport": "sse",
                "url": self.url,
                "httpx_client_factory": self.factory,
            },
        )
        protect_mcp_tools([tool])
        with self.assertRaises(MCPPolicyError):
            await tool.ainvoke({})
        self.assertEqual(len(self.requests), 1)

    async def test_actual_discovery_deadline_handles_foreign_sse_endpoint(self):
        from mcp_agent.agent import chat_node

        await self.start_fixture()
        self.mode = "sse"
        with (
            patch.dict(
                "os.environ",
                {
                    "MCP_ENDPOINT_CATALOG": json.dumps(
                        {"approved": {"transport": "sse", "url": self.url + SECRET}}
                    ),
                    "MCP_ALLOWED_ORIGINS": self.url,
                },
            ),
            patch("mcp_agent.policy.client_factory", return_value=self.factory),
            patch("mcp_agent.agent.MCP_OPERATION_TIMEOUT_SECONDS", 0.1),
            self.assertRaises(MCPTimeoutError) as caught,
        ):
            await chat_node({"messages": [], "mcp_endpoint_ids": ["approved"]}, {})
        self.assertNotIn(
            "SENTINEL", "".join(traceback.format_exception(caught.exception))
        )
        self.assertEqual(len(self.requests), 1)

    async def test_real_sdk_status_endpoint_and_stream_errors_are_private(self):
        await self.start_fixture()
        output = io.StringIO()
        handler = logging.StreamHandler(output)
        root = logging.getLogger()
        previous = root.level
        root.addHandler(handler)
        root.setLevel(logging.DEBUG)
        self.addCleanup(root.removeHandler, handler)
        self.addCleanup(root.setLevel, previous)
        for mode in ("status", "sse", "broken"):
            self.mode = mode
            tool = convert_mcp_tool_to_langchain_tool(
                None,
                Tool(name="probe", inputSchema={"type": "object", "properties": {}}),
                connection={
                    "transport": "sse",
                    "url": self.url + SECRET,
                    "httpx_client_factory": self.factory,
                },
            )
            protect_mcp_tools([tool])
            # SDK 1.30 can stall before task_status.started on a foreign SSE
            # endpoint; the production operation deadline must bound the call.
            expected = MCPPolicyError
            with (
                self.subTest(mode=mode),
                patch("mcp_agent.errors.MCP_OPERATION_TIMEOUT_SECONDS", 0.1),
                self.assertRaises(expected) as caught,
            ):
                await tool.ainvoke({})
            if mode == "sse":
                self.assertIsInstance(caught.exception, MCPTimeoutError)
            rendered = "".join(traceback.format_exception(caught.exception))
            self.assertNotIn("SENTINEL", rendered)
        self.assertNotIn("SENTINEL", output.getvalue())
