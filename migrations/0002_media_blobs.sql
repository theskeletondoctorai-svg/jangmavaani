-- Store compressed chat photos directly in Cloudflare D1 (no R2 dependency)
CREATE TABLE IF NOT EXISTS media_blobs (
  media_key TEXT PRIMARY KEY,
  uploader_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  data_b64 TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_blobs_created ON media_blobs(created_at);
