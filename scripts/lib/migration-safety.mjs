/**
 * Release-gate classification of migration SQL (used by check-critical-file-changes.mjs).
 *
 * A migration counts as destructive when it can drop, truncate, delete or rewrite
 * existing data or columns. The check is deliberately textual and conservative:
 * any UPDATE word counts, including one inside a function body or a comment.
 *
 * Two shapes only *name* the UPDATE event without changing any row, so they are
 * neutralised before the check:
 *   - the event list of a trigger definition, e.g.
 *     CREATE TRIGGER t_guard BEFORE INSERT OR UPDATE ON t ...
 *   - a PL/pgSQL test of the firing event, e.g. IF TG_OP = 'UPDATE' THEN
 * Both patterns must match in full (CREATE ... TRIGGER <name> <timing> <events> ON
 * <table>, or TG_OP compared with the quoted literal), so an UPDATE statement next
 * to them, or hidden after a comment, is still caught.
 */
const IDENT = String.raw`(?:"[^"]+"|[A-Za-z_][\w$]*)(?:\.(?:"[^"]+"|[A-Za-z_][\w$]*))?`;
const TRIGGER_EVENT = String.raw`(?:INSERT|DELETE|TRUNCATE|UPDATE(?:\s+OF\s+${IDENT}(?:\s*,\s*${IDENT})*)?)`;
const TRIGGER_HEAD = new RegExp(
  String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+${IDENT}\s+(?:BEFORE|AFTER|INSTEAD\s+OF)\s+${TRIGGER_EVENT}(?:\s+OR\s+${TRIGGER_EVENT})*\s+ON\s+${IDENT}`,
  "gi",
);
const TG_OP_TEST = /\bTG_OP\s*(?:=|<>|!=)\s*'UPDATE'/gi;
const DESTRUCTIVE = /\b(?:DROP\s+(?:TABLE|COLUMN|INDEX|TYPE|SCHEMA)|TRUNCATE|DELETE\s+FROM|UPDATE\b|ALTER\s+TABLE[\s\S]*?\b(?:DROP\s+COLUMN|ALTER\s+COLUMN|RENAME\s+(?:COLUMN|TO)))\b/i;

/** The SQL with trigger event lists and TG_OP tests no longer spelling UPDATE. */
export function withoutTriggerEventNames(sql) {
  return sql
    .replace(TRIGGER_HEAD, (head) => head.replace(/\bUPDATE\b/gi, "trigger_event"))
    .replace(TG_OP_TEST, "TG_OP = 'trigger_event'");
}

export function isDestructiveMigrationSql(sql) {
  return DESTRUCTIVE.test(withoutTriggerEventNames(sql));
}

/** The classification before trigger event names were recognised, kept for the regression audit. */
export function isDestructiveMigrationSqlLegacy(sql) {
  return DESTRUCTIVE.test(sql);
}
