// Pulse's MCP connector — the address and who may do what. The rule itself is
// enforced by the database (mcp_caller / mcp_writers in pulse_mcp.sql) and the
// pulse-mcp edge function; this only decides what the pages say.
export const MCP_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/pulse-mcp`
export const MCP_WRITERS = ['mohosin@flent.in']
export const mcpAccess = (email) => {
  const e = (email || '').trim().toLowerCase()
  if (!e.endsWith('@flent.in')) return 'none'
  return MCP_WRITERS.includes(e) ? 'write' : 'read'
}

// Where the sign-in token is about to be sent. Claude's own addresses, and a
// tool running on this computer, are expected; anything else gets a warning.
export function redirectTrust(uri) {
  let u
  try { u = new URL(uri) } catch { return { host: uri || 'unknown', known: false, local: false } }
  const host = u.hostname
  const local = host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
  const known = u.protocol === 'https:' && (/(^|\.)claude\.ai$/.test(host) || /(^|\.)claude\.com$/.test(host) || /(^|\.)anthropic\.com$/.test(host))
  return { host: local ? `this computer (${u.host})` : host, known, local }
}
