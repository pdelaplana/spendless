import en from '@/i18n/locales/en';
import pt from '@/i18n/locales/pt';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ConnectedAssistantsPage from './ConnectedAssistantsPage';

const mockUseConnections = vi.fn();
const mockMutateAsync = vi.fn();
const mockRefetch = vi.fn();
const mockShow = vi.fn();
const mockShowError = vi.fn();
const writeText = vi.fn();

vi.mock('@/hooks/functions/useMcpConnections', () => ({
  useMcpConnections: () => mockUseConnections(),
  useMcpRevokeConnection: () => ({ mutateAsync: mockMutateAsync }),
}));

vi.mock('@/hooks/ui/useAppNotifications', () => ({
  useAppNotifications: () => ({ showNotification: mockShow, showErrorNotification: mockShowError }),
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

interface AlertButton {
  text: string;
  role?: string;
  handler?: () => void;
}

vi.mock('@ionic/react', async () => {
  const actual = await vi.importActual<typeof import('@ionic/react')>('@ionic/react');
  return {
    ...actual,
    IonAlert: ({
      isOpen,
      header,
      message,
      buttons,
    }: { isOpen: boolean; header: string; message: string; buttons: AlertButton[] }) =>
      isOpen ? (
        <div role='alertdialog'>
          <h2>{header}</h2>
          <p>{message}</p>
          {buttons.map((b) => (
            <button type='button' key={b.text} data-role={b.role} onClick={() => b.handler?.()}>
              {b.text}
            </button>
          ))}
        </div>
      ) : null,
    IonButton: ({
      children,
      onClick,
      disabled,
    }: { children: React.ReactNode; onClick?: () => void; disabled?: boolean }) => (
      <button type='button' onClick={onClick} disabled={disabled}>
        {children}
      </button>
    ),
  };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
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

const ADDRESS = 'https://mcp.example.com/mcp';

const connections = [
  {
    id: 'c1',
    clientName: 'Claude',
    createdAt: '2026-12-01T10:00:00.000Z',
    lastUsedAt: '2026-12-10T10:00:00.000Z',
  },
  { id: 'c2', clientName: 'ChatGPT', createdAt: '2026-11-20T10:00:00.000Z', lastUsedAt: null },
];

const loaded = {
  data: connections,
  isPending: false,
  isError: false,
  refetch: mockRefetch,
};

describe('ConnectedAssistantsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('VITE_MCP_URL', ADDRESS);
    Object.assign(navigator, { clipboard: { writeText } });
    writeText.mockResolvedValue(undefined);
    mockMutateAsync.mockResolvedValue({ success: true });
    mockUseConnections.mockReturnValue(loaded);
  });

  it('shows the address, the three steps and two connections', () => {
    render(<ConnectedAssistantsPage />);

    expect(screen.getByText(ADDRESS)).toBeInTheDocument();
    expect(screen.getByText(en.translation.connectedAssistants.step1)).toBeInTheDocument();
    expect(screen.getByText(en.translation.connectedAssistants.step2)).toBeInTheDocument();
    expect(screen.getByText(en.translation.connectedAssistants.step3)).toBeInTheDocument();
    expect(screen.getByText('Claude')).toBeInTheDocument();
    expect(screen.getByText('ChatGPT')).toBeInTheDocument();
    expect(screen.getAllByText(/^Connected \d/)).toHaveLength(2);
  });

  it('shows the last used date, or the never-used text when it is null', () => {
    render(<ConnectedAssistantsPage />);

    expect(screen.getAllByText(/^Last used /)).toHaveLength(1);
    expect(screen.getByText('Not used yet')).toBeInTheDocument();
  });

  it('shows the empty state with no connections', () => {
    mockUseConnections.mockReturnValue({ ...loaded, data: [] });

    render(<ConnectedAssistantsPage />);

    expect(screen.getByText('No assistants connected')).toBeInTheDocument();
    expect(screen.getByText('Follow the steps above to connect one.')).toBeInTheDocument();
  });

  it('shows a loading state without rows', () => {
    mockUseConnections.mockReturnValue({ ...loaded, data: undefined, isPending: true });

    render(<ConnectedAssistantsPage />);

    expect(screen.queryByText('Claude')).not.toBeInTheDocument();
    expect(screen.queryByText('No assistants connected')).not.toBeInTheDocument();
  });

  it('shows an error with a retry button that refetches', () => {
    mockUseConnections.mockReturnValue({ ...loaded, data: undefined, isError: true });

    render(<ConnectedAssistantsPage />);

    expect(screen.getByText('Something went wrong. Try again.')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Try again'));
    expect(mockRefetch).toHaveBeenCalled();
  });

  it('copies the address and shows the copied toast', async () => {
    render(<ConnectedAssistantsPage />);

    fireEvent.click(screen.getByText('Copy address'));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(ADDRESS));
    await waitFor(() => expect(mockShow).toHaveBeenCalledWith('Address copied'));
  });

  it('shows the copy failure toast when the clipboard rejects', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    render(<ConnectedAssistantsPage />);

    fireEvent.click(screen.getByText('Copy address'));

    await waitFor(() =>
      expect(mockShowError).toHaveBeenCalledWith('Could not copy. Select the address and copy it.'),
    );
  });

  it('hides the address and steps when VITE_MCP_URL is missing, and still lists connections', () => {
    vi.stubEnv('VITE_MCP_URL', '');

    render(<ConnectedAssistantsPage />);

    expect(screen.getByText('Assistant connections are not available yet.')).toBeInTheDocument();
    expect(screen.queryByText('Copy address')).not.toBeInTheDocument();
    expect(screen.queryByText(en.translation.connectedAssistants.step1)).not.toBeInTheDocument();
    expect(screen.getByText('Claude')).toBeInTheDocument();
  });

  it('asks once, then disconnects with the connection ID and shows the toast', async () => {
    render(<ConnectedAssistantsPage />);

    fireEvent.click(screen.getAllByText('Disconnect')[0]);

    expect(screen.getByText('Disconnect Claude?')).toBeInTheDocument();
    expect(mockMutateAsync).not.toHaveBeenCalled();
    const confirm = screen
      .getAllByRole('button', { name: 'Disconnect' })
      .find((b) => b.getAttribute('data-role') === 'destructive') as HTMLElement;
    fireEvent.click(confirm);

    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalledWith({ connectionId: 'c1' }));
    await waitFor(() => expect(mockShow).toHaveBeenCalledWith('Disconnected'));
  });

  it('does not call the mutation when the alert is cancelled', () => {
    render(<ConnectedAssistantsPage />);

    fireEvent.click(screen.getAllByText('Disconnect')[0]);
    fireEvent.click(screen.getByText('Cancel'));

    expect(mockMutateAsync).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('shows the error toast when the mutation fails', async () => {
    mockMutateAsync.mockRejectedValue({ code: 'functions/internal' });
    render(<ConnectedAssistantsPage />);

    fireEvent.click(screen.getAllByText('Disconnect')[0]);
    fireEvent.click(
      screen
        .getAllByRole('button', { name: 'Disconnect' })
        .find((b) => b.getAttribute('data-role') === 'destructive') as HTMLElement,
    );

    await waitFor(() =>
      expect(mockShowError).toHaveBeenCalledWith('Something went wrong. Try again.'),
    );
    expect(mockShow).not.toHaveBeenCalledWith('Disconnected');
  });

  it('disables the row button while that disconnect runs', async () => {
    let finish: (value: unknown) => void = () => {};
    mockMutateAsync.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<ConnectedAssistantsPage />);

    fireEvent.click(screen.getAllByText('Disconnect')[0]);
    fireEvent.click(
      screen
        .getAllByRole('button', { name: 'Disconnect' })
        .find((b) => b.getAttribute('data-role') === 'destructive') as HTMLElement,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Disconnect' })[0]).toBeDisabled(),
    );
    expect(screen.getAllByRole('button', { name: 'Disconnect' })[1]).not.toBeDisabled();
    finish({ success: true });
    await waitFor(() => expect(mockShow).toHaveBeenCalledWith('Disconnected'));
  });

  it('renders a client name with markup as text', () => {
    mockUseConnections.mockReturnValue({
      ...loaded,
      data: [{ ...connections[0], clientName: '<b>x</b>' }],
    });

    const { container } = render(<ConnectedAssistantsPage />);

    expect(container.querySelector('b')).toBeNull();
    expect(screen.getByText('<b>x</b>')).toBeInTheDocument();
  });
});

describe('connectedAssistants translations', () => {
  it('has the same keys in en and pt', () => {
    const keys = (node: object): string[] => Object.keys(node).sort();
    expect(keys(pt.translation.connectedAssistants)).toEqual(
      keys(en.translation.connectedAssistants),
    );
  });
});
