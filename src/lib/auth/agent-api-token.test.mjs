import assert from "node:assert/strict";
import test from "node:test";
import { extractBearerToken, isValidAgentToken } from "./agent-api-token.ts";

test("extracts bearer token case-insensitively and trims whitespace", () => {
  assert.equal(extractBearerToken("Bearer secret-token-123456"), "secret-token-123456");
  assert.equal(extractBearerToken("bearer   secret-token-123456  "), "secret-token-123456");
  assert.equal(extractBearerToken("Basic abcdef"), null);
  assert.equal(extractBearerToken("Bearer   "), null);
  assert.equal(extractBearerToken(null), null);
});

test("validates matching token with sufficient secret length", () => {
  const secret = "ty-noodle-agent-secret-2026";
  assert.equal(isValidAgentToken(`Bearer ${secret}`, secret), true);
  assert.equal(isValidAgentToken("Bearer wrong-secret-2026-xxxxxxx", secret), false);
  assert.equal(isValidAgentToken("Bearer short", secret), false);
  assert.equal(isValidAgentToken(null, secret), false);
});

test("rejects empty, undefined, or short configured secrets", () => {
  assert.equal(isValidAgentToken("Bearer short", "short"), false);
  assert.equal(isValidAgentToken("Bearer ", ""), false);
  assert.equal(isValidAgentToken("Bearer anything-at-all-12345", undefined), false);
});
