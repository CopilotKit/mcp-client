import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MCPConfigForm } from "../app/components/MCPConfigForm";

const agent = vi.hoisted(() => ({
  state: { mcp_endpoint_ids: [] as string[], openai_api_key: "saved-key" },
  setState: vi.fn(),
}));
const registry = vi.hoisted(() => ({
  current: agent,
  revision: 0,
  listeners: new Set<() => void>(),
}));

vi.mock("@copilotkit/react-core", async () => {
  const { useCallback, useSyncExternalStore } = await import("react");
  return {
    useCoAgent: () => {
      useSyncExternalStore((listener) => {
        registry.listeners.add(listener);
        return () => { registry.listeners.delete(listener); };
      }, () => registry.revision);
      const target = registry.current;
      const state = target.state;
      // CopilotKit 1.92.0 captures the current instance, and changes the setter
      // when agent.state or agent.setState changes. Functional updates replace;
      // object updates merge. State changes notify the hook's subscriptions.
      const setState = useCallback((update: typeof state | ((previous: typeof state) => typeof state)) => {
        const previous = target.state ?? state;
        target.setState(typeof update === "function" ? update(previous) : { ...previous, ...update });
      }, [state, target]);
      return { state, setState };
    },
  };
});

function notifyRegistry() {
  registry.revision++;
  registry.listeners.forEach((listener) => listener());
}

const ids = Array.from({ length: 33 }, (_, i) => `endpoint-${i + 1}`);

function deferredCatalog() {
  let resolve!: (value: Response) => void;
  const pending = new Promise<Response>((done) => { resolve = done; });
  return { pending, resolve: () => resolve(new Response(JSON.stringify({ ids }))) };
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  registry.current = agent;
  agent.setState.mockImplementation((next) => { agent.state = next; notifyRegistry(); });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setupSaved(count: number) {
  const saved = ids.slice(0, count);
  localStorage.setItem("mcp-endpoint-ids", JSON.stringify(saved));
  localStorage.setItem("openai-api-key", JSON.stringify("saved-key"));
  agent.state = { mcp_endpoint_ids: saved, openai_api_key: "saved-key" };
  return saved;
}

function trySavingWhileUnvalidated(saved: string[]) {
  const button = screen.getByRole("button", { name: "Save API key" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("OpenAI API key"), { target: { value: "new-key" } });
  fireEvent.click(button);
  expect(JSON.parse(localStorage.getItem("mcp-endpoint-ids")!)).toEqual(saved);
  expect(agent.state.mcp_endpoint_ids).toEqual(saved);
  expect(agent.setState).not.toHaveBeenCalled();
  expect(JSON.parse(localStorage.getItem("openai-api-key")!)).toBe("saved-key");
}

describe("catalog validation gates the actual settings form", () => {
  it("keeps a draft key out of endpoint writes and both agent instances until explicit save", async () => {
    setupSaved(32);
    agent.state = { mcp_endpoint_ids: [], openai_api_key: "" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ids }))));
    const onSaved = vi.fn();
    render(<MCPConfigForm onApiKeySaved={onSaved} />);
    await waitFor(() => expect(agent.state.mcp_endpoint_ids).toHaveLength(32));
    // Unlike the existing regression, type BEFORE changing the selection.
    fireEvent.change(screen.getByLabelText("OpenAI API key"), { target: { value: "draft-key" } });
    fireEvent.click(screen.getByRole("checkbox", { name: ids[0] }));
    expect(agent.state.openai_api_key).toBe("saved-key");
    expect(agent.setState.mock.calls.every(([state]) => state.openai_api_key !== "draft-key")).toBe(true);
    expect(JSON.parse(localStorage.getItem("openai-api-key")!)).toBe("saved-key");

    const live = { state: { mcp_endpoint_ids: [] as string[], openai_api_key: "" }, setState: vi.fn() };
    live.setState.mockImplementation((next) => { live.state = next; notifyRegistry(); });
    act(() => { registry.current = live; notifyRegistry(); });
    await waitFor(() => expect(live.state.mcp_endpoint_ids).toEqual(ids.slice(1, 32)));
    expect(live.state.openai_api_key).toBe("saved-key");
    expect(live.setState.mock.calls.every(([state]) => state.openai_api_key !== "draft-key")).toBe(true);
    expect(onSaved).not.toHaveBeenCalled();

    // Stub navigation only; the actual Save handler still writes DOM Storage,
    // the cookie, validated state and the currently registered SDK instance.
    const reload = vi.fn();
    vi.stubGlobal("window", new Proxy(window, {
      get(target, key) {
        return key === "location" ? { reload } : Reflect.get(target, key, target);
      },
    }));
    fireEvent.click(screen.getByRole("button", { name: "Save API key" }));
    expect(live.state.openai_api_key).toBe("draft-key");
    expect(agent.state.openai_api_key).toBe("saved-key");
    expect(JSON.parse(localStorage.getItem("openai-api-key")!)).toBe("draft-key");
    expect(live.state.mcp_endpoint_ids).toEqual(ids.slice(1, 32));
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each(["loading", "error"])("does not replay unvalidated storage if handoff happens while catalog is %s", async (status) => {
    const saved = setupSaved(33);
    const catalog = deferredCatalog();
    const fetch = vi.fn();
    if (status === "error") fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    fetch.mockReturnValue(catalog.pending);
    vi.stubGlobal("fetch", fetch);
    render(<MCPConfigForm onApiKeySaved={vi.fn()} />);
    if (status === "error") await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/unavailable/i));
    const live = { state: { mcp_endpoint_ids: [] as string[], openai_api_key: "" }, setState: vi.fn() };
    live.setState.mockImplementation((next) => { live.state = next; notifyRegistry(); });
    act(() => { registry.current = live; notifyRegistry(); });
    expect(live.setState).not.toHaveBeenCalled();
    expect(agent.setState).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem("mcp-endpoint-ids")!)).toEqual(saved);
    if (status === "error") fireEvent.click(screen.getByRole("button", { name: "Retry endpoint catalog" }));
    await act(async () => { catalog.resolve(); });
    await waitFor(() => expect(live.state.mcp_endpoint_ids).toEqual(ids.slice(0, 32)));
    expect(live.setState).toHaveBeenCalledTimes(1);
    expect(agent.setState).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("1 additional saved endpoint");
  });

  it("reapplies the latest validated selection after provisional-to-live handoff without repeat writes", async () => {
    setupSaved(33);
    agent.state = { mcp_endpoint_ids: [], openai_api_key: "" };
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ids })));
    vi.stubGlobal("fetch", fetch);
    render(<MCPConfigForm onApiKeySaved={vi.fn()} />);
    await waitFor(() => expect(agent.state.mcp_endpoint_ids).toHaveLength(32));
    expect(agent.setState).toHaveBeenCalledTimes(1);
    // An edit during provisional initialization must also survive discovery.
    fireEvent.click(screen.getByRole("checkbox", { name: ids[0] }));
    expect(agent.state.mcp_endpoint_ids).toEqual(ids.slice(1, 32));
    const provisionalState = agent.state;
    const provisionalWrites = agent.setState.mock.calls.length;
    fireEvent.change(screen.getByLabelText("OpenAI API key"), { target: { value: "unsaved-key" } });

    const live = { state: { mcp_endpoint_ids: [] as string[], openai_api_key: "" }, setState: vi.fn() };
    live.setState.mockImplementation((next) => { live.state = next; notifyRegistry(); });
    // The pinned useAgent deletes its provisional cache and returns the newly
    // registered instance without copying state. Notify the existing hook;
    // do not remount the settings form or copy the provisional state here.
    act(() => { registry.current = live; notifyRegistry(); });
    await waitFor(() => expect(live.state.mcp_endpoint_ids).toEqual(ids.slice(1, 32)));
    expect(live.state.openai_api_key).toBe("saved-key");
    expect(live.setState).toHaveBeenCalledTimes(1);
    expect(agent.state).toBe(provisionalState);
    expect(agent.setState).toHaveBeenCalledTimes(provisionalWrites);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem("mcp-endpoint-ids")!)).toEqual(ids.slice(1, 32));
    expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(31);
    act(() => { live.state = { ...live.state, mcp_endpoint_ids: [...live.state.mcp_endpoint_ids] }; notifyRegistry(); });
    expect(live.setState).toHaveBeenCalledTimes(1);
  });

  it.each([32, 33])("preserves %i saved IDs while pending and restores after success", async (count) => {
    const saved = setupSaved(count);
    const catalog = deferredCatalog();
    vi.stubGlobal("fetch", vi.fn(() => catalog.pending));
    const onSaved = vi.fn();
    render(<MCPConfigForm onApiKeySaved={onSaved} />);
    trySavingWhileUnvalidated(saved);
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toMatch(/preserved|unchanged/i);
    await act(async () => { catalog.resolve(); });
    await waitFor(() => expect((screen.getByRole("button", { name: "Save API key" }) as HTMLButtonElement).disabled).toBe(false));
    expect(JSON.parse(localStorage.getItem("mcp-endpoint-ids")!)).toEqual(ids.slice(0, 32));
    expect(agent.state.mcp_endpoint_ids).toEqual(ids.slice(0, 32));
    expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(32);
    if (count === 33) expect(screen.getByRole("status").textContent).toContain("1 additional saved endpoint");
  });

  it("preserves 32 saved IDs on failure and restores after explicit retry", async () => {
    const saved = setupSaved(32);
    const catalog = deferredCatalog();
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 })).mockReturnValueOnce(catalog.pending);
    vi.stubGlobal("fetch", fetch);
    render(<MCPConfigForm onApiKeySaved={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/unavailable/i));
    trySavingWhileUnvalidated(saved);
    expect(screen.getByRole("status").textContent).toMatch(/preserved|unchanged/i);
    fireEvent.click(screen.getByRole("button", { name: "Retry endpoint catalog" }));
    trySavingWhileUnvalidated(saved);
    await act(async () => { catalog.resolve(); });
    await waitFor(() => expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(32));
    expect(agent.state.mcp_endpoint_ids).toEqual(saved);
    expect(JSON.parse(localStorage.getItem("mcp-endpoint-ids")!)).toEqual(saved);
    expect((screen.getByRole("button", { name: "Save API key" }) as HTMLButtonElement).disabled).toBe(false);
  });
});
