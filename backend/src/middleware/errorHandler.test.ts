import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import { z } from 'zod';
import { notFoundHandler, errorHandler } from './errorHandler.js';
import { ValidationError, NotFoundError, IntegrationNotConfiguredError } from '../utils/errors.js';

function buildTestApp() {
  const app = express();
  app.use(express.json());

  app.get('/boom/validation', () => {
    throw new ValidationError('bad field', { field: 'name' });
  });
  app.get('/boom/not-found', () => {
    throw new NotFoundError('Widget');
  });
  app.get('/boom/integration', () => {
    throw new IntegrationNotConfiguredError('AWS S3', ['AWS_REGION']);
  });
  app.get('/boom/zod', () => {
    const schema = z.object({ name: z.string() });
    schema.parse({ name: 42 }); // wrong type -> throws ZodError
  });
  app.get('/boom/unknown', () => {
    throw new Error('unexpected native error');
  });
  app.get('/ok', (_req, res) => {
    res.json({ ok: true });
  });

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

describe('errorHandler middleware', () => {
  const app = buildTestApp();

  it('passes through successful requests untouched', async () => {
    const res = await request(app).get('/ok');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('returns the correct status/code/message for a ValidationError', async () => {
    const res = await request(app).get('/boom/validation');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.message).toBe('bad field');
    expect(res.body.error.details).toEqual({ field: 'name' });
  });

  it('returns 404 for a NotFoundError', async () => {
    const res = await request(app).get('/boom/not-found');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(res.body.error.message).toBe('Widget not found');
  });

  it('returns 503 for an IntegrationNotConfiguredError', async () => {
    const res = await request(app).get('/boom/integration');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('INTEGRATION_NOT_CONFIGURED');
    expect(res.body.error.message).toContain('AWS S3');
  });

  it('returns 400 with issue details for a raw ZodError', async () => {
    const res = await request(app).get('/boom/zod');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(res.body.error.details)).toBe(true);
  });

  it('returns a generic 500 without leaking internals for an unknown Error', async () => {
    const res = await request(app).get('/boom/unknown');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(res.body.error.message).toBe('An unexpected error occurred');
    // Must NOT leak the raw native error message to the client.
    expect(JSON.stringify(res.body)).not.toContain('unexpected native error');
  });

  it('returns 404 with a NOT_FOUND code for an unmatched route', async () => {
    const res = await request(app).get('/this-route-does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(res.body.error.message).toContain('/this-route-does-not-exist');
  });
});
