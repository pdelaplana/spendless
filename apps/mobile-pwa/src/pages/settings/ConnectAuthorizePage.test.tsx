import en from '@/i18n/locales/en';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ConnectAuthorizePage, { browserNavigation } from './ConnectAuthorizePage';
import { isFramed } from './isFramed';

vi.mock('./isFramed', () => ({ isFramed: vi.fn(() => false) }));

const mockUseRequest = vi.fn();
const mockMutateAsync = vi.fn();
const mockRefetch = vi.fn();
let mockDecidePending = false;

vi.mock('@/hooks/functions/useMcpAuthorization', () => ({
  useMcpAuthorizationRequest: (id: string | undefined) => mockUseRequest(id),
  useMcpDecideAuthorization: () => ({
    mutateAsync: mockMutateAsync,
    isPending: mockDecidePending,
  }),
}));

vi.mock('@/components/layouts', () => ({
  BasePageLayout: ({ children, title }: { children: React.ReactNode; title: string }) => (
    <div>
      <h1>{title}</h1>
      {children}
    </div>
  ),
  CenterContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Content: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values: Record<string, string> = {}) => {
      const text = key
        .split('.')
        .reduce<unknown>(
          (node, part) => (node as Record<string, unknown>)?.[part],
          en.translation,
        ) as string;
      return text.replace(/\{\{(\w+)\}\}/g, (_, name) => values[name]);
    },
  }),
}));

const renderPage = (url = '/connect/authorize?request=req1') =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <ConnectAuthorizePage />
    </MemoryRouter>,
  );

const found = {
  data: { clientName: 'Claude', redirectHost: 'claude.ai' },
  isPending: false,
  isError: false,
  error: null,
  refetch: mockRefetch,
};

describe('ConnectAuthorizePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isFramed).mockReturnValue(false);
    mockDecidePending = false;
    mockUseRequest.mockReturnValue(found);
  });

  it('shows the assistant name, redirect host and the access statements', () => {
    renderPage();

    expect(mockUseRequest).toHaveBeenCalledWith('req1');
    expect(screen.getByText('Claude wants to connect to Spendless')).toBeInTheDocument();
    const host = screen.getByText('claude.ai');
    expect(host.tagName).toBe('STRONG');
    expect(host.parentElement).toHaveTextContent('Access goes to claude.ai');
    expect(screen.getByText('Read your expenses and your progress')).toBeInTheDocument();
    expect(screen.getByText('Add and edit expenses')).toBeInTheDocument();
    expect(screen.getByText('It cannot delete expenses')).toBeInTheDocument();
    expect(
      screen.getByText('Your spending data goes to the company that operates this assistant.'),
    ).toBeInTheDocument();
  });

  it('renders the assistant name as text, never as HTML', () => {
    mockUseRequest.mockReturnValue({
      ...found,
      data: { clientName: '<img src=x onerror=alert(1)>', redirectHost: 'claude.ai' },
    });

    const { container } = renderPage();

    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText(/<img src=x/)).toBeInTheDocument();
  });

  it('shows a loading state while the request loads', () => {
    mockUseRequest.mockReturnValue({ ...found, data: undefined, isPending: true });

    renderPage();

    expect(screen.queryByText('Approve')).not.toBeInTheDocument();
  });

  it('Approve calls the mutation with approve true and goes to the redirect URL', async () => {
    const assign = vi.spyOn(browserNavigation, 'assign').mockImplementation(() => {});
    mockMutateAsync.mockResolvedValue({ redirectUrl: 'https://claude.ai/cb?code=1' });
    renderPage();

    fireEvent.click(screen.getByText('Approve'));

    await waitFor(() =>
      expect(mockMutateAsync).toHaveBeenCalledWith({ requestId: 'req1', approve: true }),
    );
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://claude.ai/cb?code=1'));
  });

  it('Deny calls the mutation with approve false', async () => {
    const assign = vi.spyOn(browserNavigation, 'assign').mockImplementation(() => {});
    mockMutateAsync.mockResolvedValue({ redirectUrl: 'https://claude.ai/cb?error=access_denied' });
    renderPage();

    fireEvent.click(screen.getByText('Deny'));

    await waitFor(() =>
      expect(mockMutateAsync).toHaveBeenCalledWith({ requestId: 'req1', approve: false }),
    );
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith('https://claude.ai/cb?error=access_denied'),
    );
  });

  it('disables both buttons while a decision is in flight', () => {
    mockDecidePending = true;
    renderPage();

    expect(screen.getByText('Approve').closest('ion-button')).toHaveProperty('disabled', true);
    expect(screen.getByText('Deny').closest('ion-button')).toHaveProperty('disabled', true);
  });

  it('shows the expired state with no buttons on a not-found error', () => {
    mockUseRequest.mockReturnValue({
      ...found,
      data: undefined,
      isError: true,
      error: { code: 'functions/not-found' },
    });

    renderPage();

    expect(screen.getByText('This request expired')).toBeInTheDocument();
    expect(screen.getByText('Start the connection again from your assistant.')).toBeInTheDocument();
    expect(screen.getByText('Back to Spendless')).toBeInTheDocument();
    expect(screen.queryByText('Approve')).not.toBeInTheDocument();
    expect(screen.queryByText('Deny')).not.toBeInTheDocument();
  });

  it('shows the expired state and calls no function without a request parameter', () => {
    mockUseRequest.mockReturnValue({ ...found, data: undefined, isPending: false });

    renderPage('/connect/authorize');

    expect(mockUseRequest).toHaveBeenCalledWith(undefined);
    expect(screen.getByText('This request expired')).toBeInTheDocument();
    expect(screen.queryByText('Approve')).not.toBeInTheDocument();
    expect(mockMutateAsync).not.toHaveBeenCalled();
  });

  it('shows a generic error with a retry button for other errors', () => {
    mockUseRequest.mockReturnValue({
      ...found,
      data: undefined,
      isError: true,
      error: { code: 'functions/internal' },
    });

    renderPage();

    expect(screen.getByText('Something went wrong. Try again.')).toBeInTheDocument();
    expect(screen.queryByText('Approve')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Try again'));
    expect(mockRefetch).toHaveBeenCalled();
  });

  it('ignores a second click while a decision is being made', async () => {
    vi.spyOn(browserNavigation, 'assign').mockImplementation(() => {});
    mockMutateAsync.mockResolvedValue({ redirectUrl: 'https://claude.ai/cb?code=1' });
    renderPage();

    fireEvent.click(screen.getByText('Approve'));
    fireEvent.click(screen.getByText('Approve'));

    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalledTimes(1));
  });

  it('allows another try after the decision fails', async () => {
    mockMutateAsync.mockRejectedValueOnce(new Error('boom'));
    renderPage();

    fireEvent.click(screen.getByText('Approve'));
    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByText('Approve').closest('ion-button')).toHaveProperty('disabled', false),
    );
  });

  it('shows no buttons and skips the request when framed', () => {
    vi.mocked(isFramed).mockReturnValue(true);

    renderPage();

    expect(mockUseRequest).toHaveBeenCalledWith(undefined);
    expect(screen.queryByText('Approve')).not.toBeInTheDocument();
    expect(screen.queryByText('Deny')).not.toBeInTheDocument();
    expect(screen.getByText('Something went wrong. Try again.')).toBeInTheDocument();
  });
});
