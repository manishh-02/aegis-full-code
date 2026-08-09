/**
 * Typed application error hierarchy. All errors thrown inside route handlers
 * or services should extend AppError so the centralized error middleware can
 * produce a consistent, structured JSON response and the correct HTTP status.
 */
export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;
  public readonly isOperational: boolean;

  constructor(message: string, statusCode: number, code: string, details?: unknown) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: unknown) {
    super(message, 400, 'VALIDATION_ERROR', details);
  }
}

export class AuthenticationError extends AppError {
  constructor(message = 'Authentication required') {
    super(message, 401, 'AUTHENTICATION_ERROR');
  }
}

export class AuthorizationError extends AppError {
  constructor(message = 'You do not have permission to perform this action') {
    super(message, 403, 'AUTHORIZATION_ERROR');
  }
}

export class NotFoundError extends AppError {
  constructor(resource: string) {
    super(`${resource} not found`, 404, 'NOT_FOUND');
  }
}

export class ConflictError extends AppError {
  constructor(message: string) {
    super(message, 409, 'CONFLICT');
  }
}

export class RateLimitError extends AppError {
  constructor(message = 'Too many requests') {
    super(message, 429, 'RATE_LIMIT_EXCEEDED');
  }
}

/**
 * Thrown when a route or service requires an optional external integration
 * (GitHub App, AWS S3, OpenAI/LLM) that has no credentials configured in the
 * environment. This is the ONLY acceptable way to handle a missing
 * credential — never fabricate a response, never silently no-op.
 */
export class IntegrationNotConfiguredError extends AppError {
  constructor(integration: string, requiredVars: string[]) {
    super(
      `${integration} is not configured on this server. Set the following environment ` +
        `variable(s) in .env and restart the backend: ${requiredVars.join(', ')}`,
      503,
      'INTEGRATION_NOT_CONFIGURED',
      { integration, requiredVars }
    );
  }
}

export class UpstreamServiceError extends AppError {
  constructor(service: string, message: string, details?: unknown) {
    super(`${service} error: ${message}`, 502, 'UPSTREAM_SERVICE_ERROR', details);
  }
}
