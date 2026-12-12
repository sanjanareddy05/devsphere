CREATE SCHEMA IF NOT EXISTS api_gateway;

CREATE TABLE IF NOT EXISTS api_gateway.outbox_events (
  id              UUID PRIMARY KEY,
  event_type      TEXT NOT NULL,
  payload         JSONB NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'processing', 'published', 'failed')),
  attempts        INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_retry_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at      TIMESTAMPTZ,
  processing_at   TIMESTAMPTZ,
  claim_token     TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at    TIMESTAMPTZ,
  last_error      TEXT
);
ALTER TABLE api_gateway.outbox_events
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE api_gateway.outbox_events
  ADD COLUMN IF NOT EXISTS claim_token TEXT;
UPDATE api_gateway.outbox_events
SET expires_at = created_at + interval '2 days'
WHERE expires_at IS NULL AND event_type = 'email';

CREATE INDEX IF NOT EXISTS idx_outbox_events_dispatch
  ON api_gateway.outbox_events(status, next_retry_at, created_at);
CREATE INDEX IF NOT EXISTS idx_outbox_events_retention
  ON api_gateway.outbox_events(status, published_at, created_at);
CREATE INDEX IF NOT EXISTS idx_outbox_events_expiration
  ON api_gateway.outbox_events(status, expires_at);
