const STORAGE_KEY = 'postSignInRedirect';
const ALLOWED_PREFIX = '/connect/authorize';

const isSafePath = (path: string): boolean =>
  /^\/[^/\\]/.test(path) && path.startsWith(ALLOWED_PREFIX);

export function savePostSignInRedirect(path: string): void {
  if (!isSafePath(path)) {
    return;
  }
  sessionStorage.setItem(STORAGE_KEY, path);
}

export function takePostSignInRedirect(): string | null {
  const path = sessionStorage.getItem(STORAGE_KEY);
  sessionStorage.removeItem(STORAGE_KEY);
  return path && isSafePath(path) ? path : null;
}
