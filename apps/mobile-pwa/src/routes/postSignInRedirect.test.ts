import { beforeEach, describe, expect, it } from 'vitest';
import {
  peekPostSignInRedirect,
  savePostSignInRedirect,
  takePostSignInRedirect,
} from './postSignInRedirect';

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

  it('accepts the bare path and the path with a query', () => {
    savePostSignInRedirect('/connect/authorize');
    expect(takePostSignInRedirect()).toBe('/connect/authorize');

    savePostSignInRedirect('/connect/authorize?request=abc');
    expect(takePostSignInRedirect()).toBe('/connect/authorize?request=abc');
  });

  it.each([
    '/connect/authorizeEVIL',
    '/connect/authorize/../../x',
    '/connect/authorize%2f..',
    '/connect/authorize%2F',
    '/connect/authorize%5cx',
    '/connect/authorize%5Cx',
    '/connect/authorize\\x',
    '/connect/authorize?request=a#frag',
    '/connect/authorize?request=a\nb',
    '/connect/authorize/extra',
    `/connect/authorize?request=${'a'.repeat(600)}`,
  ])('rejects %s on save and on take', (value) => {
    savePostSignInRedirect(value);
    expect(sessionStorage.getItem('postSignInRedirect')).toBeNull();

    sessionStorage.setItem('postSignInRedirect', value);
    expect(takePostSignInRedirect()).toBeNull();
  });

  it('peek reads without removing', () => {
    savePostSignInRedirect('/connect/authorize?request=abc');

    expect(peekPostSignInRedirect()).toBe('/connect/authorize?request=abc');
    expect(takePostSignInRedirect()).toBe('/connect/authorize?request=abc');
  });
});
