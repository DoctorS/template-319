-- Full text keys avoid hash-based lock collisions. Claims and ledger entries
-- commit or roll back together; the ledger's unique key remains the final guard.
CREATE TABLE wallet_requests (
    key VARCHAR(128) PRIMARY KEY,
    created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT wallet_requests_key_format CHECK (key ~ '^[A-Za-z0-9._:-]{8,128}$')
);
INSERT INTO wallet_requests (key, created_at)
SELECT idempotency_key, created_at FROM transactions WHERE idempotency_key IS NOT NULL;

-- PostgreSQL orders NUMERIC NaN above finite numbers, so positivity alone is
-- insufficient. The finite upper bound excludes NaN as well as overflows.
ALTER TABLE transactions DROP CONSTRAINT transactions_positive_amount;
ALTER TABLE transactions ADD CONSTRAINT transactions_positive_amount
  CHECK (amount > 0 AND amount <= 9999999999999999.99);
