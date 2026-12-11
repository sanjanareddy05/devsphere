CREATE SCHEMA IF NOT EXISTS notification_service;

CREATE TABLE IF NOT EXISTS notification_service.notifications (
  event_id      UUID PRIMARY KEY,
  recipient     TEXT NOT NULL,
  subject       TEXT NOT NULL,
  text_body     TEXT NOT NULL,
  html_body     TEXT,
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'processing', 'delivered', 'dead_letter')),
  attempts      INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  processing_at TIMESTAMPTZ,
  source_topic  TEXT,
  source_partition INTEGER,
  source_offset TEXT,
  delivered_at  TIMESTAMPTZ
);
ALTER TABLE notification_service.notifications
  ADD COLUMN IF NOT EXISTS processing_at TIMESTAMPTZ;
ALTER TABLE notification_service.notifications
  ADD COLUMN IF NOT EXISTS source_topic TEXT;
ALTER TABLE notification_service.notifications
  ADD COLUMN IF NOT EXISTS source_partition INTEGER;
ALTER TABLE notification_service.notifications
  ADD COLUMN IF NOT EXISTS source_offset TEXT;
ALTER TABLE notification_service.notifications
  DROP CONSTRAINT IF EXISTS notifications_status_check;
ALTER TABLE notification_service.notifications
  ADD CONSTRAINT notifications_status_check
  CHECK (status IN ('pending', 'processing', 'delivered', 'dead_letter'));
CREATE INDEX IF NOT EXISTS idx_notifications_status_created
  ON notification_service.notifications(status, created_at);

CREATE TABLE IF NOT EXISTS notification_service.dead_letters (
  source_id     TEXT PRIMARY KEY,
  topic         TEXT NOT NULL,
  partition_id  INTEGER NOT NULL,
  message_offset TEXT NOT NULL,
  payload       JSONB NOT NULL,
  error         TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at  TIMESTAMPTZ
);
