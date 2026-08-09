import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { getGithubAccessTokenForUser } from '../db/repositories/githubConnectionRepository.js';
import * as githubApi from '../services/githubApiService.js';
import { ValidationError } from '../utils/errors.js';

export const githubRouter = Router();
githubRouter.use(requireAuth);

/**
 * GET /api/github/repos
 * Lists the authenticated GitHub account's repositories, used by the
 * frontend's "import repository" modal. Requires the user to have completed
 * the GitHub OAuth flow (GET /api/auth/github) — if no connection/token is
 * stored yet, returns a clear 400 telling the caller to connect GitHub
 * first (never fabricates a repo list).
 */
githubRouter.get('/repos', async (req, res, next) => {
  try {
    const token = await getGithubAccessTokenForUser(req.user!.id);
    if (!token) {
      throw new ValidationError(
        'No GitHub connection found for this account — connect GitHub first via /api/auth/github'
      );
    }
    const repos = await githubApi.listUserRepositories(token);
    res.json(repos);
  } catch (err) {
    next(err);
  }
});
