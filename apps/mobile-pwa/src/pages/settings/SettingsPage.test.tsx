import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SettingsPage from './SettingsPage';

vi.mock('@/components/layouts', () => ({
  BasePageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CenterContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/forms', () => ({ SelectFormField: () => null }));
vi.mock('@/components/subscription', () => ({ SubscriptionCard: () => null }));
vi.mock('@/components/shared', () => ({ ActionButton: () => null, Gap: () => null }));
vi.mock('@/components/shared/base/buttons/DestructiveButton', () => ({ default: () => null }));
const notifications = { showNotification: vi.fn(), showErrorNotification: vi.fn() };
const prompt = { showConfirmPrompt: vi.fn() };
const mutation = { mutateAsync: vi.fn(), isPending: false };
const auth = { signout: vi.fn() };
vi.mock('@/hooks', () => ({
  useAppNotifications: () => notifications,
  usePrompt: () => prompt,
}));
vi.mock('@/hooks/functions', () => ({
  useDeleteAccountFunction: () => mutation,
  useExportDataFunction: () => mutation,
}));
vi.mock('@/providers/auth', () => ({ useAuth: () => auth }));
const spendingAccount = {
  account: { id: 'a1', currency: 'USD', dateFormat: 'MM/DD/YYYY' },
  updateAccount: vi.fn(),
  didMutationFail: false,
};
vi.mock('@/providers/spendingAccount', () => ({ useSpendingAccount: () => spendingAccount }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe('SettingsPage', () => {
  it('links to the connected assistants page', () => {
    render(<SettingsPage />);

    const item = screen.getByText('connectedAssistants.settingsItem').closest('ion-item');
    expect(item).toHaveProperty('routerLink', '/settings/assistants');
  });
});
