const STORAGE_KEY = 'postSignInRedirect';
const ALLOWED_PATH = '/connect/authorize';
const MAX_LENGTH = 512;
const FORBIDDEN = /[\\#]|\.\.|%2f|%5c/i;
const hasControlCharacter = (value: string): boolean =>
  [...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);
const BASE = 'http://x';

const isSafePath = (value: string | null): value is string => {
  if (!value || value.length > MAX_LENGTH || FORBIDDEN.test(value) || hasControlCharacter(value)) {
    return false;
  }
  if (!value.startsWith(ALLOWED_PATH) || !/^(\?|$)/.test(value.slice(ALLOWED_PATH.length))) {
    return false;
  }
  try {
    const url = new URL(value, BASE);
    return url.origin === BASE && url.pathname === ALLOWED_PATH;
  } catch {
    return false;
  }
};

export function savePostSignInRedirect(path: string): void {
  if (!isSafePath(path)) {
    return;
  }
  sessionStorage.setItem(STORAGE_KEY, path);
}

export function peekPostSignInRedirect(): string | null {
  const path = sessionStorage.getItem(STORAGE_KEY);
  return isSafePath(path) ? path : null;
}

export function takePostSignInRedirect(): string | null {
  const path = peekPostSignInRedirect();
  sessionStorage.removeItem(STORAGE_KEY);
  return path;
}
