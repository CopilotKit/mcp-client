"use client";

import { useEffect, useState } from "react";
import { useCoAgent } from "@copilotkit/react-core";
import { MAX_ENDPOINT_SELECTIONS, quarantineSaved, toggleEndpoint } from "../utils/endpointSelection.mjs";

interface AgentState {
  mcp_endpoint_ids: string[];
  openai_api_key?: string;
}

export function MCPConfigForm({ onApiKeySaved }: { onApiKeySaved: () => void }) {
  const { state: agentState, setState } = useCoAgent<AgentState>({
    name: "mcp_agent",
    initialState: { mcp_endpoint_ids: [] },
  });
  const [available, setAvailable] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [notice, setNotice] = useState("Loading operator-approved endpoints. Saved endpoint selections are preserved; API-key saving is disabled until validation completes.");
  const [draftApiKey, setDraftApiKey] = useState("");
  const [catalogStatus, setCatalogStatus] = useState<"loading" | "ready" | "error">("loading");
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [validatedState, setValidatedState] = useState<AgentState | null>(null);

  useEffect(() => {
    if (catalogStatus !== "ready" || !validatedState) return;
    // Discovery can replace the provisional SDK instance without copying its
    // state. Reconcile owned fields on the current instance, including setter
    // identity changes, without refetching or publishing unvalidated storage.
    if (JSON.stringify(agentState?.mcp_endpoint_ids) === JSON.stringify(validatedState.mcp_endpoint_ids)
        && agentState?.openai_api_key === validatedState.openai_api_key
        && !Object.prototype.hasOwnProperty.call(agentState ?? {}, "mcp_config")) return;
    // Functional updates replace legacy fields instead of merging them back.
    setState(() => ({
      mcp_endpoint_ids: [...validatedState.mcp_endpoint_ids],
      openai_api_key: validatedState.openai_api_key,
    }));
  }, [catalogStatus, validatedState, agentState, setState]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setCatalogStatus("loading");
      setNotice("Loading operator-approved endpoints. Saved endpoint selections are preserved; API-key saving is disabled until validation completes.");
      // Preserve endpoint storage/state until validation succeeds. The runtime
      // state whitelist and agent catalog remain the security boundaries.
      const key = localStorage.getItem("openai-api-key");
      let savedKey = "";
      try { savedKey = key ? JSON.parse(key) : ""; } catch { /* Ignore invalid storage. */ }
      if (typeof savedKey !== "string") savedKey = "";
      if (catalogAttempt === 0) setDraftApiKey(savedKey);
      try {
        const response = await fetch("/api/mcp-endpoints", { cache: "no-store" });
        if (!response.ok) throw new Error();
        const { ids } = await response.json();
        if (!Array.isArray(ids) || ids.some((id: unknown) => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id))) throw new Error();
        if (cancelled) return;
        let saved: unknown = [];
        let legacy: unknown = null;
        try { saved = JSON.parse(localStorage.getItem("mcp-endpoint-ids") || "[]"); } catch { saved = [null]; }
        try { legacy = JSON.parse(localStorage.getItem("mcp-agent-state") || "null"); } catch { legacy = { invalid: true }; }
        const clean = quarantineSaved(saved, ids);
        const old = quarantineSaved(legacy, []);
        localStorage.removeItem("mcp-agent-state");
        localStorage.setItem("mcp-endpoint-ids", JSON.stringify(clean.accepted));
        setAvailable(ids);
        setSelected(clean.accepted);
        setValidatedState({ mcp_endpoint_ids: clean.accepted, openai_api_key: savedKey });
        const migrationNotice = clean.rejectedCount + old.rejectedCount > 0
          ? "Removed saved local commands, raw URLs, or unavailable endpoints. Replace them by selecting an operator-approved endpoint below."
          : "Only operator-approved endpoint IDs are sent to the agent. Server validation remains authoritative.";
        setNotice(clean.overflowCount > 0
          ? `Restored the first ${MAX_ENDPOINT_SELECTIONS} saved endpoints; ${clean.overflowCount} additional saved endpoint(s) were not selected. Deselect an endpoint before choosing a replacement. ${migrationNotice}`
          : migrationNotice);
        setCatalogStatus("ready");
      } catch {
        if (!cancelled) {
          setCatalogStatus("error");
          setNotice("Endpoint catalog unavailable. Saved endpoint selections are unchanged. API-key saving is disabled until the catalog can be validated. Retry to restore your selections.");
        }
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [catalogAttempt]);

  function toggle(id: string) {
    if (catalogStatus !== "ready" || !validatedState) return;
    const result = toggleEndpoint(selected, id, available);
    if (result.limitReached) {
      setNotice(`You can select up to ${MAX_ENDPOINT_SELECTIONS} endpoints. Your current selection is unchanged. Deselect an endpoint before choosing a replacement.`);
      return;
    }
    const next = result.accepted;
    setNotice(`Saved ${next.length} of ${MAX_ENDPOINT_SELECTIONS} endpoint selections.`);
    setSelected(next);
    localStorage.setItem("mcp-endpoint-ids", JSON.stringify(next));
    // Selection changes preserve the committed key; typing is only a draft.
    setValidatedState({ ...validatedState, mcp_endpoint_ids: next });
  }

  function saveKey() {
    if (catalogStatus !== "ready") return;
    const { accepted } = quarantineSaved(selected, available);
    localStorage.setItem("mcp-endpoint-ids", JSON.stringify(accepted));
    localStorage.setItem("openai-api-key", JSON.stringify(draftApiKey));
    document.cookie = `openai-api-key=${encodeURIComponent(draftApiKey)};path=/;SameSite=Strict`;
    const nextState = { mcp_endpoint_ids: accepted, openai_api_key: draftApiKey };
    setValidatedState(nextState);
    setState(() => ({ ...nextState, mcp_endpoint_ids: [...accepted] }));
    onApiKeySaved();
    window.location.reload();
  }

  return (
    <section className="space-y-6 p-6 text-slate-700">
      <h1 className="text-2xl font-semibold">MCP settings</h1>
      <p role="status" className="rounded border p-3 text-sm">{notice}</p>
      {catalogStatus === "error" && <button onClick={() => setCatalogAttempt((attempt) => attempt + 1)} className="rounded border px-4 py-2">Retry endpoint catalog</button>}
      <fieldset className="space-y-3" disabled={catalogStatus !== "ready"}>
        <legend className="font-medium">Operator-approved endpoints</legend>
        {catalogStatus === "ready" && <p id="endpoint-selection-limit" className="text-sm" aria-live="polite">{selected.length} of {MAX_ENDPOINT_SELECTIONS} endpoints selected. Deselect an endpoint to make room when at the limit.</p>}
        {catalogStatus === "ready" && available.length === 0 && <p>No endpoints are available. Ask the operator to configure the server catalog.</p>}
        {available.map((id) => (
          <label key={id} className="flex gap-2">
            <input type="checkbox" aria-describedby="endpoint-selection-limit" checked={selected.includes(id)} onChange={() => toggle(id)} />
            {id}
          </label>
        ))}
      </fieldset>
      <p className="text-sm">Raw URLs and local commands cannot be entered in the browser. Local development requires server-owned configuration and an explicit unsafe agent flag.</p>
      <label className="block">
        OpenAI API key
        <input type="password" autoComplete="off" aria-describedby="api-key-save-help" value={draftApiKey} onChange={(event) => setDraftApiKey(event.target.value)} className="mt-2 block w-full rounded border p-2" />
      </label>
      <p id="api-key-save-help" className="text-sm">Key edits take effect only after Save API key. Changing endpoints keeps the last saved key.</p>
      <button onClick={saveKey} disabled={catalogStatus !== "ready"} className="rounded bg-indigo-600 px-4 py-2 text-white disabled:cursor-not-allowed disabled:opacity-50">Save API key</button>
    </section>
  );
}
