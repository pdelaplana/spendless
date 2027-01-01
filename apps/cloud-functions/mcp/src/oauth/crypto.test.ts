import { describe, expect, it } from 'vitest';
import { randomToken, sha256, verifyPkce } from './crypto.js';

describe('randomToken', () => {
  it('returns 43 base64url characters', () => {
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('returns a different value on each call', () => {
    expect(randomToken()).not.toBe(randomToken());
  });
});

describe('sha256', () => {
  it('returns the lowercase hex digest', () => {
    expect(sha256('abc')).toMatch(/^ba7816bf/);
    expect(sha256('abc')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('verifyPkce', () => {
  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

  it('accepts the RFC 7636 verifier and challenge pair', () => {
    expect(verifyPkce(verifier, challenge)).toBe(true);
  });

  it('rejects a different verifier', () => {
    expect(verifyPkce('a-different-verifier-value-that-is-long-enough-43', challenge)).toBe(false);
  });

  it('rejects a challenge of a different length without throwing', () => {
    expect(verifyPkce(verifier, 'short')).toBe(false);
  });
});
