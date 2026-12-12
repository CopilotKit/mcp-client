export const MAX_ENDPOINT_SELECTIONS = 32;

// Deliberately keep legacy values (which may contain secrets) out of the result.
export function quarantineSaved(saved, allowedIds) {
  const allowed = new Set(allowedIds);
  const candidates = Array.isArray(saved) ? saved : [];
  const valid = [...new Set(candidates.filter((id) => typeof id === "string" && allowed.has(id)))];
  const accepted = valid.slice(0, MAX_ENDPOINT_SELECTIONS);
  const overflowCount = valid.length - accepted.length;
  const rejectedCount = Array.isArray(saved)
    ? saved.length - valid.length
    : saved && typeof saved === "object" ? Object.keys(saved).length : saved ? 1 : 0;
  return { accepted, rejectedCount, overflowCount };
}

// Used by settings before every selection write. At capacity, keep the current
// selection intact so the user can explicitly deselect an endpoint to replace.
export function toggleEndpoint(selected, id, allowedIds) {
  const { accepted } = quarantineSaved(selected, allowedIds);
  if (accepted.includes(id)) {
    return { accepted: accepted.filter((item) => item !== id), limitReached: false };
  }
  if (accepted.length === MAX_ENDPOINT_SELECTIONS) {
    return { accepted, limitReached: true };
  }
  return { accepted: allowedIds.includes(id) ? [...accepted, id] : accepted, limitReached: false };
}

// Whitelist state before the LangGraph adapter can submit or trace it. Legacy
// clients cannot smuggle raw URLs through an old config field or malformed ID.
export function graphState(state) {
  const ids = state?.mcp_endpoint_ids;
  const valid = Array.isArray(ids) && ids.length <= MAX_ENDPOINT_SELECTIONS && ids.every((id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id));
  return {
    mcp_endpoint_ids: valid ? [...new Set(ids)] : [],
    ...(typeof state?.openai_api_key === "string" ? { openai_api_key: state.openai_api_key } : {}),
  };
}
