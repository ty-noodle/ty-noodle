import { timingSafeEqual } from "node:crypto";

const MIN_SECRET_LENGTH = 16;

/**
 * Extracts a Bearer token from an Authorization header value.
 */
export function extractBearerToken(authorizationHeader: string | null): string | null {
  if (!authorizationHeader) {
    return null;
  }

  const match = authorizationHeader.match(/^\s*Bearer\s+(.+?)\s*$/i);
  if (!match) {
    return null;
  }

  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

/**
 * Validates the Authorization header against the configured AGENT_API_TOKEN
 * using a constant-time comparison.
 */
export function isValidAgentToken(
  authorizationHeader: string | null,
  configuredSecret: string | undefined,
): boolean {
  const secret = String(configuredSecret ?? "").trim();
  if (secret.length < MIN_SECRET_LENGTH) {
    return false;
  }

  const token = extractBearerToken(authorizationHeader);
  if (!token) {
    return false;
  }

  const providedBuf = Buffer.from(token);
  const expectedBuf = Buffer.from(secret);

  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return timingSafeEqual(providedBuf, expectedBuf);
}
