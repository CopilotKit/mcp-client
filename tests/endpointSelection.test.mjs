import assert from "node:assert/strict";
import test from "node:test";
import { graphState, quarantineSaved, toggleEndpoint } from "../app/utils/endpointSelection.mjs";

test("mixed saved IDs and legacy entries quarantine secrets without dropping valid IDs", () => {
  const result = quarantineSaved(["approved", "removed", { transport: "stdio", command: "private" }, { url: "/SENTINEL?secret=SENTINEL" }, "approved"], ["approved"]);
  assert.deepEqual(result, { accepted: ["approved"], rejectedCount: 4, overflowCount: 0 });
  assert.ok(!JSON.stringify(result).includes("SENTINEL"));
});

test("legacy URL and stdio records are never migrated into graph state", () => {
  assert.deepEqual(quarantineSaved({ old: { transport: "stdio" }, remote: { url: "/SENTINEL?secret=SENTINEL" } }, ["approved"]), { accepted: [], rejectedCount: 2, overflowCount: 0 });
  assert.deepEqual(quarantineSaved(null, []), { accepted: [], rejectedCount: 0, overflowCount: 0 });
});

const approved = Array.from({ length: 33 }, (_, i) => `endpoint-${i + 1}`);

test("restore 32 approved saved IDs without changing graph selection", () => {
  const saved = approved.slice(0, 32);
  const restored = quarantineSaved(saved, approved);
  assert.deepEqual(restored, { accepted: saved, rejectedCount: 0, overflowCount: 0 });
  assert.deepEqual(graphState({ mcp_endpoint_ids: restored.accepted }).mcp_endpoint_ids, saved);
});

test("restore 33 approved saved IDs retains first 32 and reports overflow", () => {
  const restored = quarantineSaved(approved, approved);
  assert.deepEqual(restored, { accepted: approved.slice(0, 32), rejectedCount: 0, overflowCount: 1 });
  // This is the exact selection persisted and submitted by settings on restore.
  const persisted = JSON.parse(JSON.stringify(restored.accepted));
  assert.deepEqual(graphState({ mcp_endpoint_ids: persisted }).mcp_endpoint_ids, approved.slice(0, 32));
});

test("settings toggle saves the 32nd ID and refuses the 33rd without clearing", () => {
  const at32 = toggleEndpoint(approved.slice(0, 31), approved[31], approved);
  assert.equal(at32.limitReached, false);
  assert.deepEqual(at32.accepted, approved.slice(0, 32));
  const at33 = toggleEndpoint(at32.accepted, approved[32], approved);
  assert.equal(at33.limitReached, true);
  assert.deepEqual(at33.accepted, at32.accepted);
  assert.deepEqual(graphState({ mcp_endpoint_ids: at33.accepted }).mcp_endpoint_ids, at32.accepted);
  const removed = toggleEndpoint(at33.accepted, approved[0], approved);
  const replacement = toggleEndpoint(removed.accepted, approved[32], approved);
  assert.equal(replacement.limitReached, false);
  assert.equal(replacement.accepted.length, 32);
  assert.ok(replacement.accepted.includes(approved[32]));
  assert.ok(!replacement.accepted.includes(approved[0]));
});

test("adapter state whitelist keeps legacy raw endpoints out of graph telemetry", () => {
  const raw = { mcp_config: { old: { url: "https://example.com/SENTINEL?token=SENTINEL" } }, mcp_endpoint_ids: ["approved"] };
  assert.deepEqual(graphState(raw), { mcp_endpoint_ids: ["approved"] });
  assert.ok(!JSON.stringify(graphState(raw)).includes("SENTINEL"));
  assert.deepEqual(graphState({ mcp_endpoint_ids: ["https://example.com/SENTINEL?token=SENTINEL"] }), { mcp_endpoint_ids: [] });
});
