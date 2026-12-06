-- Period 0 represents the calendar year. Existing journal dates never change.
CREATE TABLE IF NOT EXISTS accounting_periods (
  period_year integer NOT NULL CHECK (period_year BETWEEN 1900 AND 9998),
  period_month integer NOT NULL CHECK (period_month BETWEEN 0 AND 12),
  closed boolean NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (period_year, period_month)
);

ALTER TABLE accounting_periods ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS financial_audit_logs_period_key_idx
  ON financial_audit_logs ((new_values ->> 'periodKey'), created_at DESC)
  WHERE action IN ('accounting_period_closed', 'accounting_period_reopened');

-- A posting takes a shared lock for its year. Closing takes the exclusive
-- lock before re-reading the checklist so it also sees any racing posting.
CREATE OR REPLACE FUNCTION ajn_guard_accounting_dates(first_date date, second_date date)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  year_a int := extract(year from first_date);
  year_b int := extract(year from second_date);
BEGIN
  PERFORM pg_advisory_xact_lock_shared(614122, least(year_a, year_b));
  IF year_a <> year_b THEN
    PERFORM pg_advisory_xact_lock_shared(614122, greatest(year_a, year_b));
  END IF;
  IF EXISTS (
    SELECT 1 FROM accounting_periods p WHERE p.closed AND (
      (p.period_year = year_a AND p.period_month IN (0, extract(month from first_date)::int)) OR
      (p.period_year = year_b AND p.period_month IN (0, extract(month from second_date)::int))
    )
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'AJ001', MESSAGE = 'Closed AJN accounting period';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION ajn_guard_financial_transaction_period()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM ajn_guard_accounting_dates(NEW.transaction_date, NEW.transaction_date);
  ELSIF OLD.approval_status = 'executed' THEN
    -- A reversal posted in an open period may add the link back to its
    -- closed original. Only reversal tracing and the edit time are exempt.
    IF (to_jsonb(NEW) - ARRAY['reversal_txn_id','reversal_reason','reversed_by','reversed_by_name','reversed_at','updated_at'])
        IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['reversal_txn_id','reversal_reason','reversed_by','reversed_by_name','reversed_at','updated_at']) THEN
      PERFORM ajn_guard_accounting_dates(OLD.transaction_date, NEW.transaction_date);
    END IF;
  ELSIF NEW.approval_status = 'executed' OR NEW.approval_status = 'pending'
        OR NEW.transaction_date IS DISTINCT FROM OLD.transaction_date THEN
    PERFORM ajn_guard_accounting_dates(NEW.transaction_date, NEW.transaction_date);
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION ajn_guard_financial_ledger_period()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  posting_date date;
  previous_date date;
  parent record;
  previous_id integer;
BEGIN
  previous_id := NEW.transaction_id;
  IF TG_OP = 'UPDATE' THEN previous_id := OLD.transaction_id; END IF;
  FOR parent IN SELECT id, transaction_date FROM financial_transactions
    WHERE id IN (previous_id, NEW.transaction_id) ORDER BY id FOR SHARE
  LOOP
    IF parent.id = NEW.transaction_id THEN posting_date := parent.transaction_date; END IF;
    IF parent.id = previous_id THEN previous_date := parent.transaction_date; END IF;
  END LOOP;
  IF coalesce(previous_date, posting_date) IS NOT NULL THEN
    PERFORM ajn_guard_accounting_dates(coalesce(previous_date, posting_date), coalesce(posting_date, previous_date));
  END IF;
  RETURN NEW;
END;
$$;

DO $$ BEGIN
  -- Pin lookup to the migrated schema, even when the app's posting role has
  -- a narrower search path or cannot read the period table directly.
  EXECUTE format('ALTER FUNCTION %I.ajn_guard_accounting_dates(date,date) SET search_path TO pg_catalog, %I, pg_temp', current_schema(), current_schema());
  EXECUTE format('ALTER FUNCTION %I.ajn_guard_financial_transaction_period() SET search_path TO pg_catalog, %I, pg_temp', current_schema(), current_schema());
  EXECUTE format('ALTER FUNCTION %I.ajn_guard_financial_ledger_period() SET search_path TO pg_catalog, %I, pg_temp', current_schema(), current_schema());
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'financial_transactions_period_guard' AND tgrelid = 'financial_transactions'::regclass) THEN
    CREATE TRIGGER financial_transactions_period_guard BEFORE INSERT OR UPDATE ON financial_transactions
      FOR EACH ROW EXECUTE FUNCTION ajn_guard_financial_transaction_period();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'financial_ledger_period_guard' AND tgrelid = 'financial_ledger_entries'::regclass) THEN
    CREATE TRIGGER financial_ledger_period_guard BEFORE INSERT OR UPDATE ON financial_ledger_entries
      FOR EACH ROW EXECUTE FUNCTION ajn_guard_financial_ledger_period();
  END IF;
END $$;
