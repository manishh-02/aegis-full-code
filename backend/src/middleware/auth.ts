import type { Request, Response, NextFunction } from 'express';
import { verifyAccessToken } from '../services/tokenService.js';
import { AuthenticationError, AuthorizationError } from '../utils/errors.js';
import type { UserRole } from '../types/domain.js';

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    throw new AuthenticationError('Missing or malformed Authorization header');
  }
  const token = header.slice('Bearer '.length);
  try {
    const payload = verifyAccessToken(token);
    req.user = { id: payload.sub, email: payload.email, role: payload.role as UserRole };
    next();
  } catch {
    throw new AuthenticationError('Access token is invalid or has expired');
  }
}

/** Optional auth: attaches req.user if a valid token is present, otherwise continues. */
export function optionalAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    try {
      const payload = verifyAccessToken(header.slice('Bearer '.length));
      req.user = { id: payload.sub, email: payload.email, role: payload.role as UserRole };
    } catch {
      // ignore invalid token for optional auth
    }
  }
  next();
}

export function requireRole(...roles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) {
      throw new AuthenticationError();
    }
    if (!roles.includes(req.user.role)) {
      throw new AuthorizationError(`This action requires one of the following roles: ${roles.join(', ')}`);
    }
    next();
  };
}
