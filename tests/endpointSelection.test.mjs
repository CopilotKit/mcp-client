import assert from "node:assert/strict";
import test from "node:test";
import { graphState, quarantineSaved } from "../app/utils/endpointSelection.mjs";

test("mixed saved IDs and legacy entries quarantine secrets without dropping valid IDs", () => {
  const result = quarantineSaved(["approved", "removed", { transport: "stdio", command: "private" }, { url: "/SENTINEL?secret=SENTINEL" }, "approved"], ["approved"]);
  assert.deepEqual(result, { accepted: ["approved"], rejectedCount: 4 });
  assert.ok(!JSON.stringify(result).includes("SENTINEL"));
});

test("legacy URL and stdio records are never migrated into graph state", () => {
  assert.deepEqual(quarantineSaved({ old: { transport: "stdio" }, remote: { url: "/SENTINEL?secret=SENTINEL" } }, ["approved"]), { accepted: [], rejectedCount: 2 });
  assert.deepEqual(quarantineSaved(null, []), { accepted: [], rejectedCount: 0 });
});

test("adapter state whitelist keeps legacy raw endpoints out of graph telemetry", () => {
  const raw = { mcp_config: { old: { url: "https://example.com/SENTINEL?token=SENTINEL" } }, mcp_endpoint_ids: ["approved"] };
  assert.deepEqual(graphState(raw), { mcp_endpoint_ids: ["approved"] });
  assert.ok(!JSON.stringify(graphState(raw)).includes("SENTINEL"));
  assert.deepEqual(graphState({ mcp_endpoint_ids: ["https://example.com/SENTINEL?token=SENTINEL"] }), { mcp_endpoint_ids: [] });
});
