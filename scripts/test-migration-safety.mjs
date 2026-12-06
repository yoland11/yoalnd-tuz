// Release-gate migration classification: trigger event names are not data changes,
// every real UPDATE (and every other destructive form) still blocks.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  isDestructiveMigrationSql as destructive,
  isDestructiveMigrationSqlLegacy as legacy,
} from "./lib/migration-safety.mjs";

const trigger = "CREATE TRIGGER t_guard BEFORE INSERT OR UPDATE ON t FOR EACH ROW EXECUTE FUNCTION f();";

// Shapes that only name the UPDATE event.
for (const sql of [
  trigger,
  "create trigger t_guard after update on public.t for each row execute function f();",
  'CREATE OR REPLACE TRIGGER "Guard" BEFORE UPDATE OF status, amount OR DELETE ON "public"."t" FOR EACH ROW EXECUTE FUNCTION f();',
  "CREATE CONSTRAINT TRIGGER t_guard AFTER INSERT OR UPDATE ON t DEFERRABLE FOR EACH ROW EXECUTE FUNCTION f();",
  "CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF TG_OP = 'UPDATE' THEN RETURN NEW; END IF; RETURN NEW; END $$;",
  "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'g') THEN\n    CREATE TRIGGER g BEFORE INSERT OR UPDATE ON t\n      FOR EACH ROW EXECUTE FUNCTION f();\n  END IF; END $$;",
]) assert.equal(destructive(sql), false, `trigger event names are not data changes:\n${sql}`);

// Real data changes and every other destructive form still block.
for (const sql of [
  "UPDATE t SET x = 1;",
  "update only t set x = 1 where id = 2;",
  `${trigger}\nUPDATE t SET x = 1;`,
  "-- CREATE TRIGGER x AFTER\nUPDATE t SET x = 1;",
  "-- runs after\nUPDATE t SET x = 1;",
  "CREATE TRIGGER g AFTER INSERT ON t FOR EACH ROW EXECUTE FUNCTION f(); UPDATE t SET x = 1;",
  "CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE t SET x = 1; RETURN NEW; END $$;",
  "WITH moved AS (SELECT id FROM t) UPDATE t SET x = 1 FROM moved WHERE moved.id = t.id;",
  "SELECT id FROM t FOR UPDATE;",
  "CREATE TRIGGER g BEFORE TRUNCATE ON t FOR EACH STATEMENT EXECUTE FUNCTION f();",
  "DROP TABLE t;",
  "TRUNCATE t;",
  "DELETE FROM t;",
  "ALTER TABLE t DROP COLUMN x;",
  "ALTER TABLE t ALTER COLUMN x TYPE int;",
  "ALTER TABLE t RENAME COLUMN x TO y;",
]) assert.equal(destructive(sql), true, `still destructive:\n${sql}`);

// Additive work stays allowed.
for (const sql of [
  "CREATE TABLE IF NOT EXISTS t (id int primary key);",
  "ALTER TABLE t ADD COLUMN IF NOT EXISTS parent_id integer;",
  "CREATE INDEX IF NOT EXISTS t_idx ON t (id);",
]) assert.equal(destructive(sql), false, `additive:\n${sql}`);

// Audit of every migration in the repository: only files whose UPDATE words are
// all trigger event names may change classification.
const folder = "lib/db/migrations";
const changed = [];
for (const name of readdirSync(folder).filter((file) => file.endsWith(".sql")).sort()) {
  const sql = readFileSync(path.join(folder, name), "utf8");
  if (destructive(sql) !== legacy(sql)) changed.push(name);
  assert.ok(!destructive(sql) || legacy(sql), `${name}: the refined check must never flag more than before`);
}
assert.deepEqual(changed, ["0144_accounting_periods.sql"], `classification changed only for 0144, got: ${changed.join(", ")}`);
assert.equal(destructive(readFileSync(path.join(folder, "0143_accounting_chart_hierarchy.sql"), "utf8")), false);

console.log(`PASS migration safety: trigger event names allowed, real UPDATE/DROP/TRUNCATE/DELETE/ALTER still blocked; only 0144 changes classification across ${readdirSync(folder).filter((file) => file.endsWith(".sql")).length} migrations`);
