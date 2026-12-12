// Deliberately keep legacy values (which may contain secrets) out of the result.
export function quarantineSaved(saved, allowedIds) {
  const allowed = new Set(allowedIds);
  const candidates = Array.isArray(saved) ? saved : [];
  const accepted = [...new Set(candidates.filter((id) => typeof id === "string" && allowed.has(id)))];
  const rejectedCount = Array.isArray(saved)
    ? saved.length - accepted.length
    : saved && typeof saved === "object" ? Object.keys(saved).length : saved ? 1 : 0;
  return { accepted, rejectedCount };
}

// Whitelist state before the LangGraph adapter can submit or trace it. Legacy
// clients cannot smuggle raw URLs through an old config field or malformed ID.
export function graphState(state) {
  const ids = state?.mcp_endpoint_ids;
  const valid = Array.isArray(ids) && ids.length <= 32 && ids.every((id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id));
  return {
    mcp_endpoint_ids: valid ? [...new Set(ids)] : [],
    ...(typeof state?.openai_api_key === "string" ? { openai_api_key: state.openai_api_key } : {}),
  };
}
