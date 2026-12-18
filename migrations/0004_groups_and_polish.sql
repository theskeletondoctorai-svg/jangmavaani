-- v7 Squads / Group Chats, Voice Notes, Profile Status & Group Reactions
PRAGMA foreign_keys = OFF;

ALTER TABLE users ADD COLUMN status_text TEXT;

-- Recreate messages table cleanly to allow kind = 'voice' while preserving all rows and reactions
CREATE TABLE IF NOT EXISTS messages_v7 (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('text', 'image', 'voice', 'room_invite')),
  body TEXT,
  media_key TEXT,
  room_code TEXT,
  created_at INTEGER NOT NULL,
  read_at INTEGER,
  reply_to_id TEXT
);

INSERT INTO messages_v7 (id, conversation_id, sender_id, kind, body, media_key, room_code, created_at, read_at, reply_to_id)
  SELECT id, conversation_id, sender_id, kind, body, media_key, room_code, created_at, read_at, reply_to_id
  FROM messages;

DROP TABLE messages;
ALTER TABLE messages_v7 RENAME TO messages;

CREATE INDEX IF NOT EXISTS idx_msg_conv_time ON messages(conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_msg_media ON messages(media_key);

-- Groups / Squads
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '⚡',
  creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pinned_message_id TEXT,
  last_message_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  joined_at INTEGER NOT NULL,
  last_read_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_group_members_user ON group_members(user_id, group_id);

CREATE TABLE IF NOT EXISTS group_messages (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('text', 'image', 'voice', 'room_invite')),
  body TEXT,
  media_key TEXT,
  room_code TEXT,
  reply_to_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_group_msgs_group_time ON group_messages(group_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_group_msgs_media ON group_messages(media_key);

CREATE TABLE IF NOT EXISTS group_message_reactions (
  message_id TEXT NOT NULL REFERENCES group_messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id)
);

PRAGMA foreign_keys = ON;
