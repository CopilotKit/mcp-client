import os
import unittest
from unittest.mock import patch

from mcp_agent.policy import MCPPolicyError, validate_config


class PolicyTests(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, {}, clear=True)
        self.env.start()
        self.addCleanup(self.env.stop)

    def test_stdio_default_and_opt_in(self):
        config = {"local": {"transport": "stdio", "command": "python", "args": []}}
        with self.assertRaises(MCPPolicyError):
            validate_config(config)
        os.environ["MCP_UNSAFE_ALLOW_LOCAL_CONFIG"] = "true"
        self.assertEqual(validate_config(config), config)

    def test_missing_and_malformed(self):
        for config in (None, [], {"x": {}}, {"x": {"transport": "other"}}):
            with self.subTest(config=config), self.assertRaises(MCPPolicyError):
                validate_config(config)

    def test_remote_origin(self):
        os.environ["MCP_ALLOWED_ORIGINS"] = "https://example.com"
        for url in (
            "https://evil.example",
            "http://127.0.0.1",
            "http://169.254.169.254",
            "http://10.0.0.1",
            "https://example.com.evil",
            "https://user:secret@example.com",
            "file:///tmp/x",
        ):
            with self.subTest(url=url), self.assertRaises(MCPPolicyError):
                validate_config({"x": {"transport": "sse", "url": url}})
        self.assertIn(
            "httpx_client_factory",
            validate_config(
                {"x": {"transport": "sse", "url": "https://example.com/events"}}
            )["x"],
        )

    def test_unknown_fields(self):
        os.environ["MCP_ALLOWED_ORIGINS"] = "https://example.com"
        with self.assertRaises(MCPPolicyError):
            validate_config(
                {
                    "x": {
                        "transport": "sse",
                        "url": "https://example.com",
                        "headers": {"Host": "internal"},
                    }
                }
            )


class TransportTests(unittest.IsolatedAsyncioTestCase):
    async def test_dns_pinning_and_endpoint_rejection(self):
        from unittest.mock import AsyncMock

        import httpx2 as httpx
        from mcp_agent.policy import PublicOriginTransport, origin

        transport = PublicOriginTransport({origin("https://example.com")})
        await transport.inner.aclose()
        transport.inner = AsyncMock()
        transport.inner.handle_async_request.return_value = httpx.Response(200)
        loop = __import__("asyncio").get_running_loop()
        public = [(2, 1, 6, "", ("93.184.216.34", 443))]
        with patch.object(loop, "getaddrinfo", AsyncMock(return_value=public)) as dns:
            await transport.handle_async_request(
                httpx.Request("GET", "https://example.com/sse")
            )
            request = transport.inner.handle_async_request.call_args.args[0]
            self.assertEqual(request.url.host, "93.184.216.34")
            self.assertEqual(request.headers["host"], "example.com")
            self.assertEqual(request.extensions["sni_hostname"], "example.com")
            self.assertEqual(dns.await_count, 1)
        for ip in (
            "127.0.0.1",
            "10.0.0.1",
            "169.254.169.254",
            "::1",
            "::ffff:127.0.0.1",
        ):
            with (
                patch.object(
                    loop,
                    "getaddrinfo",
                    AsyncMock(return_value=[(2, 1, 6, "", (ip, 443))]),
                ),
                self.assertRaises(MCPPolicyError),
            ):
                await transport.handle_async_request(
                    httpx.Request("POST", "https://example.com/messages")
                )
        with (
            patch.object(loop, "getaddrinfo", AsyncMock(return_value=public)),
            self.assertRaises(MCPPolicyError),
        ):
            await transport.handle_async_request(
                httpx.Request("POST", "https://other.example/messages")
            )
        self.assertEqual(transport.inner.handle_async_request.await_count, 1)
        await transport.aclose()

    async def test_private_literal_even_if_allowlisted(self):
        from mcp_agent.policy import origin

        for url in ("http://127.0.0.1", "http://10.0.0.1", "http://[::1]"):
            with self.assertRaises(MCPPolicyError):
                origin(url)

    async def test_agent_rejects_before_client(self):
        from mcp_agent.agent import chat_node

        with patch("mcp_agent.agent.MultiServerMCPClient") as client:
            with self.assertRaises(MCPPolicyError):
                await chat_node(
                    {
                        "mcp_config": {
                            "x": {
                                "transport": "stdio",
                                "command": "anything",
                                "args": [],
                            }
                        }
                    },
                    {},
                )
            client.assert_not_called()


class AdditionalPolicyTests(unittest.TestCase):
    def test_flag_is_explicit_and_origins_exact(self):
        with patch.dict(
            os.environ,
            {
                "MCP_UNSAFE_ALLOW_LOCAL_CONFIG": "1",
                "MCP_ALLOWED_ORIGINS": "https://example.com",
            },
            clear=True,
        ):
            for config in (
                {"x": {"transport": "stdio", "command": "python", "args": []}},
                {"x": {"transport": "http", "url": "https://example.com:8443"}},
                {"x": {"transport": "http", "url": "https://example.com:0"}},
                {"x": {"transport": "http", "url": "http://example.com"}},
            ):
                with self.assertRaises(MCPPolicyError):
                    validate_config(config)
            self.assertEqual(validate_config({}), {})

    def test_client_disables_proxies_and_redirects(self):
        from mcp_agent.policy import client_factory

        client = client_factory(frozenset())()
        self.assertFalse(client.follow_redirects)
        self.assertFalse(client.trust_env)
