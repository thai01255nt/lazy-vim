// Reserved-tag grammar for intent docstrings (§E.3.5).
import { AC_ID_RE, DEC_ID_RE, LEGACY_AC_RE, LEGACY_DEC_RE, LEGACY_TASK_RE, TASK_ID_RE } from "./specids.mjs";
export const RESERVED = ["task", "impl", "status", "prio", "calls", "concurrency", "covers", "ac", "kind", "origin", "risk", "dec", "catches", "notest"];
const LISTS = new Set(["task", "calls", "covers", "ac", "dec"]);
const TASKID = TASK_ID_RE;
const ACID = AC_ID_RE;
// `@dec PWR-D1` (a change's design decision); a bare `D-n` stays valid only for a v0.5 planning file's decision
const DECID = { test: (x) => DEC_ID_RE.test(x) || LEGACY_DEC_RE.test(x) };
const LEGACY = { task: LEGACY_TASK_RE, ac: LEGACY_AC_RE };
// `~n` is the suffix the index gives the n-th symbol of one name in a file (the body of a Python function with overloads)
const REF = /^(?:[\w./@-]+#)?[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:~\d+)?$/;
const ENUMS = {
  // 0.25: test-author = test support (fixtures, fakes, builders, test helpers) the test-author writes in /hitl:test
  impl: ["agent", "manual", "test-author"],
  status: ["skeleton", "wip", "red", "green", "verified", "done"],
  concurrency: ["none", "shared-state", "async", "locks", "io"],
  kind: ["example", "property", "concurrency", "golden", "metamorphic", "regression"],
  origin: ["skeleton", "test-author", "human", "agent-posthoc"],
  risk: ["low", "high"],
};
const ITEM = { task: TASKID, ac: ACID, calls: REF, covers: REF, dec: DECID };
// 0.16: free-text scalars (a test's `@catches <the defect it catches>`)
const TEXT = new Set(["catches"]);
// 0.30: `@notest [reason]` — the human exempts this code symbol from the test-coverage rule; the reason is optional
// (bare tag → ""). Part of the intent hash, so adding, removing or rewording it after approval is intent drift.
const OPTIONAL = new Set(["notest"]);

export const emptyTags = () => ({ task: [], impl: null, status: null, prio: null, calls: [], concurrency: null, covers: [], ac: [], kind: null, origin: null, risk: null, dec: [], catches: null, notest: null });

const AT = /(^|\s)@([A-Za-z][\w-]*)/g;

/** Returns [[tag, value]…] when every @word on the line is reserved, else null (the line is prose). */
export function tagLine(line) {
  const hits = [...line.matchAll(AT)];
  if (!hits.length || hits.some((m) => !RESERVED.includes(m[2]))) return null;
  return hits.map((m, i) => {
    const start = m.index + m[0].length;
    const end = i + 1 < hits.length ? hits[i + 1].index : line.length;
    return [m[2], line.slice(start, end).trim()];
  });
}

// 0.31: Google-style docstring sections; their indented lines keep indentation and `*args` stars in the prose
const SECTION = /^(?:Args|Returns|Raises|Yields):$/;

/**
 * parseDoc(doc) → {prose, hashProse, tags, errors}. `prose` is the intent as shown and locked. `hashProse` is the text the
 * intent hash is taken over: every line trimmed and one leading `*` dropped, as before 0.31, so no stored hash changes.
 */
export function parseDoc(doc) {
  const tags = emptyTags();
  const errors = [];
  const extra = {};
  const prose = []; // [shown, hashed] per prose line
  let section = null; // indentation of the open section header
  const bad = (tag, value, message) => {
    errors.push({ tag, value, message });
    (extra[tag] ||= []).push(value);
  };
  for (const raw of String(doc ?? "").split(/\r?\n/)) {
    const line = raw.replace(/^\s*\*(?!\/)\s?/, "").trim();
    const pairs = tagLine(line);
    if (!pairs) {
      const indent = raw.length - raw.trimStart().length;
      const inside = section != null && line && indent > section;
      if (line && !inside) section = SECTION.test(raw.trim()) ? indent : null;
      prose.push([inside ? " ".repeat(indent - section) + raw.trim() : line, line]);
      continue;
    }
    section = null;
    for (const [tag, value] of pairs) {
      if (OPTIONAL.has(tag)) { tags[tag] = value.replace(/\s+/g, " "); continue; }
      if (!value) { bad(tag, value, `@${tag} needs a value`); continue; }
      if (LISTS.has(tag)) {
        // 0.16: items are separated by commas and/or spaces (`@ac PWR-T12.AC1 FEC-T1.AC4`)
        for (const item of value.split(/[\s,]+/).filter(Boolean)) {
          if (ITEM[tag].test(item)) { if (!tags[tag].includes(item)) tags[tag].push(item); }
          else if (LEGACY[tag]?.test(item)) bad(tag, item, `invalid @${tag} item "${item}" (pre-0.13 id: run /hitl:migrate)`);
          else bad(tag, item, `invalid @${tag} item "${item}"`);
        }
      } else if (TEXT.has(tag)) tags[tag] = value;
      else if (tag === "prio") {
        if (/^\d+$/.test(value)) tags.prio = Number(value); else bad(tag, value, `invalid @prio "${value}"`);
      } else if (ENUMS[tag].includes(value)) tags[tag] = value;
      else bad(tag, value, `invalid @${tag} "${value}" (expected ${ENUMS[tag].join("|")})`);
    }
  }
  // collapse blank-line runs, trim leading/trailing blanks
  const lines = [];
  for (const l of prose) if (l[1] || (lines.length && lines.at(-1)[1])) lines.push(l);
  while (lines.length && !lines.at(-1)[1]) lines.pop();
  if (Object.keys(extra).length) tags.extra = extra;
  const text = (k) => lines.map((l) => l[k]).join("\n");
  return { prose: text(0), hashProse: text(1), tags, errors };
}

/** Replace only the @status value inside a doc comment / docstring source text. */
export function formatStatusEdit(docText, newStatus) {
  const rx = /(^|[\s*])@status([ \t]+)([A-Za-z-]+)/;
  if (rx.test(docText)) return docText.replace(rx, (_, pre, ws) => `${pre}@status${ws}${newStatus}`);
  const task = /(^|[\s*])(@task[ \t]+[^\n@]*?)([ \t]*)(?=\s@|\r?\n|$)/;
  return task.test(docText) ? docText.replace(task, (_, pre, t) => `${pre}${t} @status ${newStatus}`) : docText;
}

/** True when the symbol carries `@notest` (with or without a reason). */
export const hasNoTest = (tags) => tags?.notest != null;

/**
 * Canonical form of the intent-relevant tags (calls + concurrency, 0.30: + notest and its reason) used in intentHash.
 * `notest` is appended only when present, so the hash of a symbol without it is the same as before 0.30.
 */
export const canonicalIntentTags = (tags) => `calls:${[...(tags.calls || [])].sort().join(",")};concurrency:${tags.concurrency ?? ""}`
  + (hasNoTest(tags) ? `;notest:${tags.notest}` : "");
