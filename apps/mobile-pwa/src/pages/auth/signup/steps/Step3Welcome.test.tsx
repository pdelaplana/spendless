import { savePostSignInRedirect } from '@/routes/postSignInRedirect';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Step3Welcome } from './Step3Welcome';

vi.mock('@/components/shared', () => ({
  ActionButton: ({ label, routerLink }: { label: string; routerLink: string }) => (
    <a href={routerLink}>{label}</a>
  ),
}));

describe('Step3Welcome', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('links Get Started to the spending page by default', () => {
    render(<Step3Welcome name='Ana' />);

    expect(screen.getByText('Get Started')).toHaveAttribute('href', '/spending');
  });

  it('links Get Started to the saved approval path and clears it', () => {
    savePostSignInRedirect('/connect/authorize?request=abc');

    render(<Step3Welcome name='Ana' />);

    expect(screen.getByText('Get Started')).toHaveAttribute(
      'href',
      '/connect/authorize?request=abc',
    );
    expect(sessionStorage.getItem('postSignInRedirect')).toBeNull();
  });
});
