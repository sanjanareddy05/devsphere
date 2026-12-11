CREATE SCHEMA IF NOT EXISTS file_service;

CREATE TABLE IF NOT EXISTS file_service.file_objects (
  id           UUID PRIMARY KEY,
  workspace_id UUID NOT NULL,
  channel_id   UUID NOT NULL,
  owner_id     UUID NOT NULL,
  object_key   TEXT UNIQUE NOT NULL,
  filename     TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes   BIGINT NOT NULL CHECK (size_bytes > 0),
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'ready')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_file_objects_channel
  ON file_service.file_objects(channel_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_file_objects_owner
  ON file_service.file_objects(owner_id, created_at DESC);
