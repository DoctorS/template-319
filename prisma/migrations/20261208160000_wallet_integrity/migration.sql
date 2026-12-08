-- Preserve the existing seed migrations; normalize money before accepting writes.
ALTER TABLE transactions ALTER COLUMN amount TYPE NUMERIC(18, 2)
  USING round(amount::numeric, 2);
ALTER TABLE transactions ALTER COLUMN created_at SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE transactions ADD COLUMN idempotency_key TEXT;
ALTER TABLE transactions ADD CONSTRAINT transactions_positive_amount CHECK (amount > 0);
ALTER TABLE transactions ADD CONSTRAINT transactions_has_endpoint
  CHECK (account_from IS NOT NULL OR account_to IS NOT NULL);
ALTER TABLE transactions ADD CONSTRAINT transactions_distinct_endpoints
  CHECK (account_from IS DISTINCT FROM account_to);
ALTER TABLE transactions ADD CONSTRAINT transactions_not_own_parent
  CHECK (parent_id IS DISTINCT FROM id);
ALTER TABLE accounts ADD CONSTRAINT accounts_currency_format CHECK (currency ~ '^[A-Z]{3}$');
CREATE UNIQUE INDEX users_name_key ON users(name);
CREATE UNIQUE INDEX transactions_idempotency_key_key ON transactions(idempotency_key);
CREATE INDEX accounts_user_id_idx ON accounts(user_id);
CREATE INDEX transactions_account_from_created_at_id_idx ON transactions(account_from, created_at, id);
CREATE INDEX transactions_account_to_created_at_id_idx ON transactions(account_to, created_at, id);
CREATE INDEX transactions_parent_id_idx ON transactions(parent_id);
ALTER TABLE transactions DROP CONSTRAINT transactions_account_from_fkey;
ALTER TABLE transactions DROP CONSTRAINT transactions_account_to_fkey;
ALTER TABLE transactions DROP CONSTRAINT transactions_parent_id_fkey;
ALTER TABLE transactions ADD CONSTRAINT transactions_account_from_fkey
  FOREIGN KEY (account_from) REFERENCES accounts(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE transactions ADD CONSTRAINT transactions_account_to_fkey
  FOREIGN KEY (account_to) REFERENCES accounts(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE transactions ADD CONSTRAINT transactions_parent_id_fkey
  FOREIGN KEY (parent_id) REFERENCES transactions(id) ON DELETE RESTRICT ON UPDATE CASCADE;
SELECT setval(pg_get_serial_sequence('users', 'id'), (SELECT max(id) FROM users));
SELECT setval(pg_get_serial_sequence('accounts', 'id'), (SELECT max(id) FROM accounts));
SELECT setval(pg_get_serial_sequence('transactions', 'id'), (SELECT max(id) FROM transactions));
