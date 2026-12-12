import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MCPConfigForm } from "../app/components/MCPConfigForm";

const agent = vi.hoisted(() => ({
  state: { mcp_endpoint_ids: [] as string[], openai_api_key: "saved-key" },
  setState: vi.fn(),
}));

vi.mock("@copilotkit/react-core", () => ({
  useCoAgent: () => ({ setState: agent.setState }),
}));

const ids = Array.from({ length: 33 }, (_, i) => `endpoint-${i + 1}`);

function deferredCatalog() {
  let resolve!: (value: Response) => void;
  const pending = new Promise<Response>((done) => { resolve = done; });
  return { pending, resolve: () => resolve(new Response(JSON.stringify({ ids }))) };
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  agent.setState.mockImplementation((update) => { agent.state = update(agent.state); });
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
