import { describe, it, expect } from 'vitest';
import {
  AppError,
  ValidationError,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ConflictError,
  RateLimitError,
  IntegrationNotConfiguredError,
  UpstreamServiceError,
} from './errors.js';

describe('AppError hierarchy', () => {
  it('sets statusCode, code, message and isOperational on the base class', () => {
    const err = new AppError('something broke', 418, 'TEAPOT');
    expect(err).toBeInstanceOf(Error);
    expect(err.statusCode).toBe(418);
    expect(err.code).toBe('TEAPOT');
    expect(err.message).toBe('something broke');
    expect(err.isOperational).toBe(true);
    expect(err.name).toBe('AppError');
  });

  it('ValidationError produces HTTP 400 with details preserved', () => {
    const err = new ValidationError('bad input', { field: 'email' });
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(400);
    expect(err.code).toBe('VALIDATION_ERROR');
    expect(err.details).toEqual({ field: 'email' });
  });

  it('AuthenticationError defaults to a sensible message and 401', () => {
    const err = new AuthenticationError();
    expect(err.statusCode).toBe(401);
    expect(err.code).toBe('AUTHENTICATION_ERROR');
    expect(err.message).toBe('Authentication required');
  });

  it('AuthorizationError defaults to a sensible message and 403', () => {
    const err = new AuthorizationError();
    expect(err.statusCode).toBe(403);
    expect(err.code).toBe('AUTHORIZATION_ERROR');
  });

  it('NotFoundError interpolates the resource name and returns 404', () => {
    const err = new NotFoundError('Repository');
    expect(err.statusCode).toBe(404);
    expect(err.message).toBe('Repository not found');
    expect(err.code).toBe('NOT_FOUND');
  });

  it('ConflictError returns 409 with the given message', () => {
    const err = new ConflictError('Repository already imported');
    expect(err.statusCode).toBe(409);
    expect(err.code).toBe('CONFLICT');
  });

  it('RateLimitError defaults to 429', () => {
    const err = new RateLimitError();
    expect(err.statusCode).toBe(429);
    expect(err.code).toBe('RATE_LIMIT_EXCEEDED');
  });

  it('IntegrationNotConfiguredError returns 503 and lists the required env vars', () => {
    const err = new IntegrationNotConfiguredError('AWS S3', ['AWS_REGION', 'AWS_S3_BUCKET']);
    expect(err.statusCode).toBe(503);
    expect(err.code).toBe('INTEGRATION_NOT_CONFIGURED');
    expect(err.message).toContain('AWS S3');
    expect(err.message).toContain('AWS_REGION');
    expect(err.message).toContain('AWS_S3_BUCKET');
    expect(err.details).toEqual({
      integration: 'AWS S3',
      requiredVars: ['AWS_REGION', 'AWS_S3_BUCKET'],
    });
  });

  it('UpstreamServiceError returns 502 and prefixes the service name', () => {
    const err = new UpstreamServiceError('GitHub API', 'rate limited');
    expect(err.statusCode).toBe(502);
    expect(err.code).toBe('UPSTREAM_SERVICE_ERROR');
    expect(err.message).toBe('GitHub API error: rate limited');
  });

  it('every subclass is distinguishable via instanceof for middleware dispatch', () => {
    const errs: AppError[] = [
      new ValidationError('x'),
      new AuthenticationError(),
      new AuthorizationError(),
      new NotFoundError('X'),
      new ConflictError('x'),
      new RateLimitError(),
      new IntegrationNotConfiguredError('X', []),
      new UpstreamServiceError('X', 'x'),
    ];
    for (const err of errs) {
      expect(err).toBeInstanceOf(AppError);
      expect(err).toBeInstanceOf(Error);
    }
  });
});
