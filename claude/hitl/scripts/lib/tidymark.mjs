// The text of a `hitl: tidy` marker and the modes of /hitl:tidy (0.31). A module of its own: the adapters need it, and
// tidymarks.mjs needs the adapters.

/** clean-tags is the default; args and concise are done by the hitl:tidier agent, the other two by the CLI. */
export const MODES = ["args", "non-args", "concise", "clean-tags"];
export const DEFAULT_MODES = ["clean-tags"];
export const AGENT_MODES = ["args", "concise"];
export const needsAgent = (modes) => modes.some((m) => AGENT_MODES.includes(m));
/** Why a mode list is refused, or null. */
export const modesError = (modes) => {
  const odd = modes.filter((m) => !MODES.includes(m));
  if (odd.length) return `unknown mode "${odd[0]}" (modes: ${MODES.join(", ")})`;
  return modes.includes("args") && modes.includes("non-args") ? "args and non-args exclude each other" : null;
};

/**
 * Marker `hitl: tidy [modes] [: instruction]` in the text of a line comment (without its opener), else null:
 * {modes: [], instruction: ""}, or {bad: why} for a marker that cannot be read.
 */
export function markerOf(comment) {
  const m = /^\s*hitl:\s*tidy(?![a-z0-9])(.*)$/is.exec(String(comment ?? "")); // "tidying up" is prose
  if (!m) return null;
  const at = m[1].indexOf(":"), head = at < 0 ? m[1] : m[1].slice(0, at);
  if (/^[^\s,]/.test(head)) return { bad: `unknown marker "tidy${head.trim()}"` };
  const modes = [...new Set(head.toLowerCase().split(/[\s,]+/).filter(Boolean))], bad = modesError(modes);
  return bad ? { bad } : { modes, instruction: at < 0 ? "" : m[1].slice(at + 1).trim() };
}
