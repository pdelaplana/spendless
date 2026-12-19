import { beforeEach, describe, expect, it } from 'vitest';
import { savePostSignInRedirect, takePostSignInRedirect } from './postSignInRedirect';

describe('postSignInRedirect', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('returns a saved connect path once, then null', () => {
    savePostSignInRedirect('/connect/authorize?request=abc');

    expect(takePostSignInRedirect()).toBe('/connect/authorize?request=abc');
    expect(takePostSignInRedirect()).toBeNull();
  });

  it('ignores paths outside /connect/authorize', () => {
    savePostSignInRedirect('/settings');

    expect(takePostSignInRedirect()).toBeNull();
  });

  it('ignores protocol-relative and absolute URLs', () => {
    savePostSignInRedirect('//evil.example');
    expect(takePostSignInRedirect()).toBeNull();

    savePostSignInRedirect('https://evil.example/connect/authorize');
    expect(takePostSignInRedirect()).toBeNull();
    expect(sessionStorage.getItem('postSignInRedirect')).toBeNull();
  });

  it('ignores a tampered stored value', () => {
    sessionStorage.setItem('postSignInRedirect', '//evil.example');

    expect(takePostSignInRedirect()).toBeNull();
  });
});
