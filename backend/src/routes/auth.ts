import { Router } from 'express';
import { z } from 'zod';
import { config, isGithubOAuthConfigured } from '../config/env.js';
import * as authService from '../services/authService.js';
import { IntegrationNotConfiguredError, ValidationError } from '../utils/errors.js';
import { rateLimit } from '../middleware/rateLimit.js';
import * as githubOAuthService from '../services/githubOAuthService.js';

export const authRouter = Router();

const REFRESH_COOKIE = 'aegis_refresh_token';

function setRefreshCookie(res: import('express').Response, token: string, expiresAt: Date) {
  res.cookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: config.NODE_ENV === 'production',
    sameSite: 'lax',
    expires: expiresAt,
    path: '/api/auth',
  });
}

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(1).max(200),
});

authRouter.post('/register', rateLimit('auth-register', { max: 10, windowMs: 60_000 }), async (req, res, next) => {
  try {
    const body = registerSchema.parse(req.body);
    const result = await authService.registerWithPassword(body);
    setRefreshCookie(res, result.refreshToken, result.refreshTokenExpiresAt);
    res.status(201).json({ user: result.user, accessToken: result.accessToken });
  } catch (err) {
    next(err);
  }
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

authRouter.post('/login', rateLimit('auth-login', { max: 20, windowMs: 60_000 }), async (req, res, next) => {
  try {
    const body = loginSchema.parse(req.body);
    const result = await authService.loginWithPassword(body);
    setRefreshCookie(res, result.refreshToken, result.refreshTokenExpiresAt);
    res.json({ user: result.user, accessToken: result.accessToken });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/refresh', async (req, res, next) => {
  try {
    const token = req.cookies?.[REFRESH_COOKIE];
    if (!token || typeof token !== 'string') {
      throw new ValidationError('No refresh token present');
    }
    const result = await authService.refreshSession(token);
    setRefreshCookie(res, result.refreshToken, result.refreshTokenExpiresAt);
    res.json({ user: result.user, accessToken: result.accessToken });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', async (req, res, next) => {
  try {
    const token = req.cookies?.[REFRESH_COOKIE];
    await authService.logout(token);
    res.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

/**
 * Begins the GitHub OAuth authorization-code flow. Requires GITHUB_CLIENT_ID
 * and GITHUB_CLIENT_SECRET to be set — returns a clear 503 otherwise instead
 * of redirecting to a broken GitHub URL.
 */
authRouter.get('/github', (req, res, next) => {
  try {
    if (!isGithubOAuthConfigured()) {
      throw new IntegrationNotConfiguredError('GitHub OAuth', [
        'GITHUB_CLIENT_ID',
        'GITHUB_CLIENT_SECRET',
      ]);
    }
    const state = githubOAuthService.createOAuthState();
    res.cookie('aegis_oauth_state', state, { httpOnly: true, sameSite: 'lax', maxAge: 10 * 60 * 1000 });
    res.redirect(githubOAuthService.buildAuthorizeUrl(state));
  } catch (err) {
    next(err);
  }
});

authRouter.get('/github/callback', async (req, res, next) => {
  try {
    if (!isGithubOAuthConfigured()) {
      throw new IntegrationNotConfiguredError('GitHub OAuth', [
        'GITHUB_CLIENT_ID',
        'GITHUB_CLIENT_SECRET',
      ]);
    }
    const { code, state } = req.query;
    const expectedState = req.cookies?.aegis_oauth_state;
    if (!code || typeof code !== 'string') {
      throw new ValidationError('Missing authorization code from GitHub');
    }
    if (!state || state !== expectedState) {
      throw new ValidationError('OAuth state mismatch — possible CSRF attempt');
    }
    const result = await githubOAuthService.exchangeCodeForSession(code);
    setRefreshCookie(res, result.refreshToken, result.refreshTokenExpiresAt);
    res.clearCookie('aegis_oauth_state');
    res.redirect(`${config.FRONTEND_BASE_URL}/auth/callback`);
  } catch (err) {
    next(err);
  }
});
