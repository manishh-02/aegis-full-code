-- GitHub rolled out short-lived OAuth App user tokens (8h access token +
-- 6-month refresh token) enabled BY DEFAULT for all newly-created OAuth
-- Apps (GitHub changelog 2026-08-14, "Rotating tokens for OAuth apps").
-- Any OAuth App registered after that date — such as this project's own
-- Client ID (Ov23li...) — now issues an access_token that expires 8 hours
-- after it is minted, alongside a refresh_token GitHub expects the caller
-- to use to mint a new pair before/after expiry.
--
-- Without persisting expires_at + the refresh token, every stored GitHub
-- connection silently goes stale ~8 hours after the user connects, and any
-- later call to the GitHub API (e.g. starting a repository scan) fails with
-- a genuine upstream `401 Bad credentials` — the token in the database is
-- valid GitHub OAuth data, it has just expired. See
-- backend/src/services/githubOAuthService.ts and
-- backend/src/db/repositories/githubConnectionRepository.ts for the
-- corresponding application-layer fix (capture + auto-refresh).
ALTER TABLE github_connections
  ADD COLUMN refresh_token_encrypted TEXT,
  ADD COLUMN access_token_expires_at TIMESTAMPTZ,
  ADD COLUMN refresh_token_expires_at TIMESTAMPTZ;
