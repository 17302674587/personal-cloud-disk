-- ============================================================
-- 私人云盘 · D1 数据库结构（v2：无账号体系）
-- 说明：
--   1. 全站无账号、无密码、无会话。访问凭证是一把共享密钥 ACCESS_KEY，
--      存在 Worker secret 里，不进数据库。
--   2. 直链 Token 是随机能力凭证，数据库只存 SHA-256 哈希 + 明文
--      （明文仅用于列表再次复制，不是密码）。
--   3. 用 wrangler d1 execute personal-cloud-db --file=./schema.sql 初始化。
-- ============================================================

-- 文件 / 文件夹元数据。path 是规范化后的 R2 对象 key（以 / 分隔，无 ..）。
CREATE TABLE IF NOT EXISTS files (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,          -- 展示用文件名，可中文
  path       TEXT NOT NULL UNIQUE,   -- R2 key，规范化、安全
  parent     TEXT NOT NULL DEFAULT '',-- 父目录 path，根目录为 ''
  is_dir     INTEGER NOT NULL DEFAULT 0,
  size       INTEGER NOT NULL DEFAULT 0,
  mime       TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_files_parent ON files(parent);
CREATE INDEX IF NOT EXISTS idx_files_name   ON files(name);

-- 下载直链。token_hash 是随机 Token 的 SHA-256，URL 里只出现明文 Token。
CREATE TABLE IF NOT EXISTS links (
  token_hash  TEXT PRIMARY KEY,
  token_plain TEXT NOT NULL,         -- 明文能力凭证，仅用于列表展示与再次复制（不是密码）
  file_path   TEXT NOT NULL,         -- 指向的 R2 key
  file_name   TEXT NOT NULL,         -- 生成时的文件名快照
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER,               -- NULL = 永久有效
  status      TEXT NOT NULL DEFAULT 'active', -- active / revoked
  revoked_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_links_status ON links(status);
