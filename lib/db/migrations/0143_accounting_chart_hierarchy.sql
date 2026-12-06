-- Only explicit account links belong here. Legacy accounts remain at the root.
ALTER TABLE financial_accounts ADD COLUMN IF NOT EXISTS parent_account_id integer;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'financial_accounts'::regclass
      AND conname = 'financial_accounts_parent_account_id_fkey'
  ) THEN
    ALTER TABLE financial_accounts
      ADD CONSTRAINT financial_accounts_parent_account_id_fkey
      FOREIGN KEY (parent_account_id) REFERENCES financial_accounts (id) ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'financial_accounts'::regclass
      AND conname = 'financial_accounts_parent_not_self'
  ) THEN
    ALTER TABLE financial_accounts
      ADD CONSTRAINT financial_accounts_parent_not_self CHECK (parent_account_id <> id);
  END IF;
END $$;
