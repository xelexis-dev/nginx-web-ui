CREATE TABLE backup_operation_proofs (
    id uuid PRIMARY KEY,
    session_digest text NOT NULL,
    operation_digest text NOT NULL,
    expires_at timestamptz NOT NULL,
    challenge bytea,
    challenge_origin text,
    proved_at timestamptz,
    consumed_at timestamptz,
    revealed_at timestamptz,
    downloaded_at timestamptz,
    confirmed_at timestamptz
);
CREATE INDEX backup_operation_proofs_expiry_idx ON backup_operation_proofs (expires_at);
