import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ProtectedRoute from './ProtectedRoute';
import { takePostSignInRedirect } from './postSignInRedirect';

const mockUseAuth = vi.fn();
vi.mock('@/providers/auth', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('@ionic/react', () => ({
  IonLoading: () => <div data-testid='loading' />,
}));

const renderAt = (url: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Route path='/start'>
        <div>start page</div>
      </Route>
      <ProtectedRoute path='/connect/authorize' exact>
        <div>protected page</div>
      </ProtectedRoute>
    </MemoryRouter>,
  );

describe('ProtectedRoute', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('saves the connect path and query for a signed-out user', () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: false, authStateLoading: false });

    renderAt('/connect/authorize?request=abc');

    expect(screen.getByText('start page')).toBeInTheDocument();
    expect(takePostSignInRedirect()).toBe('/connect/authorize?request=abc');
  });

  it('renders the page for a signed-in user and saves nothing', () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, authStateLoading: false });

    renderAt('/connect/authorize?request=abc');

    expect(screen.getByText('protected page')).toBeInTheDocument();
    expect(takePostSignInRedirect()).toBeNull();
  });
});
