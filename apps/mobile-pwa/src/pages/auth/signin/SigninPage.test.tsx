import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SigninPage from './SigninPage';

vi.mock('@providers/auth/useAuth', () => ({
  useAuth: () => ({
    signin: vi.fn(),
    signInWithGoogle: vi.fn(),
    isSigningIn: false,
    isSigningInWithGoogle: false,
    error: null,
    isAuthenticated: false,
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@components/layouts/AuthPageLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/156.0.0.0 Safari/537.36';

describe('SigninPage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('explains the Google sign-in limit in the Gemini Windows app', () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
      `${CHROME} GeminiWindowsApp/1.29.3 (prod)`,
    );
    render(<SigninPage />);
    expect(screen.getByText('auth.geminiAppHint')).toBeDefined();
  });

  it('shows no hint in a normal browser', () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(CHROME);
    render(<SigninPage />);
    expect(screen.queryByText('auth.geminiAppHint')).toBeNull();
  });
});
