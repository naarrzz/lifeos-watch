-- Pairing codes (6 digits, 10 minutes, one use) and watch tokens (only the SHA-256 is kept).
CREATE TABLE IF NOT EXISTS codes (code TEXT PRIMARY KEY, uid TEXT NOT NULL, name TEXT, exp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tokens (hash TEXT PRIMARY KEY, uid TEXT NOT NULL, created INTEGER NOT NULL, last_used INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS tokens_uid ON tokens (uid);
-- Claude connector keys (Time Log MCP server, mcp.js); only the SHA-256 is kept.
CREATE TABLE IF NOT EXISTS mcp_keys (hash TEXT PRIMARY KEY, uid TEXT NOT NULL, created INTEGER NOT NULL, last_used INTEGER NOT NULL);
-- iPhone app tokens, one per phone (POST /tl/queue only); only the SHA-256 is kept.
CREATE TABLE IF NOT EXISTS phone_tokens (hash TEXT PRIMARY KEY, uid TEXT NOT NULL, device TEXT NOT NULL, created INTEGER NOT NULL, last_used INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS phone_tokens_uid ON phone_tokens (uid);
