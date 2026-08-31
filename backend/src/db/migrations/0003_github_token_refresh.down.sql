ALTER TABLE github_connections
  DROP COLUMN refresh_token_encrypted,
  DROP COLUMN access_token_expires_at,
  DROP COLUMN refresh_token_expires_at;
