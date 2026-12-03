import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import PartnerWebhooks from './PartnerWebhooks';

const partner = { id: 'sam', name: 'Sam', telegramChannel: '-100123', revision: 1,
  webhook: { enabled: false, url: '', incomingEnabled: false, confirmationChannel: '' } };

test('configures both directions and displays a generated key only in the current view', async () => {
  const user = userEvent.setup();
  const onSave = jest.fn(async input => ({ ...input, revision: 2, webhookTokenConfigured: true, webhookToken: 'new-secret-key' }));
  const { rerender, unmount } = render(<PartnerWebhooks partner={partner} onSave={onSave} />);
  await user.click(screen.getByRole('button', { name: 'Edit webhooks' }));
  await user.click(screen.getByRole('checkbox', { name: /Also send bets/ }));
  await user.type(screen.getByLabelText('Partner webhook URL'), 'https://partner.example/bets');
  await user.click(screen.getByRole('checkbox', { name: 'Allow incoming bet confirmations' }));
  await user.type(screen.getByLabelText('Confirmation Telegram channel'), '@confirmation_channel');
  await user.click(screen.getByRole('button', { name: 'Save webhooks' }));
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ id: 'sam', revision: 1, webhook: {
    enabled: true, url: 'https://partner.example/bets', incomingEnabled: true, confirmationChannel: '@confirmation_channel',
  } }), partner);
  expect(await screen.findByLabelText('Webhook access key')).toHaveValue('new-secret-key');
  const saved = { ...partner, revision: 2, webhookTokenConfigured: true, webhook: onSave.mock.calls[0][0].webhook };
  rerender(<PartnerWebhooks partner={saved} onSave={onSave} />);
  expect(screen.getByLabelText('Incoming webhook endpoint')).toHaveValue(`${window.location.origin}/api/webhooks/partners/sam/confirms`);
  await user.click(screen.getByRole('button', { name: 'Hide access key' }));
  expect(screen.queryByLabelText('Webhook access key')).not.toBeInTheDocument();
  unmount();
  render(<PartnerWebhooks partner={saved} onSave={onSave} />);
  expect(screen.queryByLabelText('Webhook access key')).not.toBeInTheDocument();
});

test('failed settings remain editable without claiming that a key was saved', async () => {
  const user = userEvent.setup();
  const onSave = jest.fn().mockRejectedValueOnce(new Error('Partner changed. Refresh partners.'));
  render(<PartnerWebhooks partner={partner} onSave={onSave} />);
  await user.click(screen.getByRole('button', { name: 'Edit webhooks' }));
  await user.click(screen.getByRole('button', { name: 'Save webhooks' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Partner changed');
  expect(screen.getByRole('button', { name: 'Save webhooks' })).toBeEnabled();
  expect(screen.queryByLabelText('Webhook access key')).not.toBeInTheDocument();
});

test('settings retain the revision from when editing began after a background refresh', async () => {
  const user = userEvent.setup();
  const onSave = jest.fn(async input => input);
  const { rerender } = render(<PartnerWebhooks partner={partner} onSave={onSave} />);
  await user.click(screen.getByRole('button', { name: 'Edit webhooks' }));
  rerender(<PartnerWebhooks partner={{ ...partner, revision: 2 }} onSave={onSave} />);
  await user.click(screen.getByRole('button', { name: 'Save webhooks' }));
  expect(onSave.mock.calls[0][0].revision).toBe(1);
});

test('replacing the access key uses the current saved settings and displays the new key', async () => {
  const user = userEvent.setup();
  const saved = { ...partner, revision: 3, webhookTokenConfigured: true, webhook: { ...partner.webhook, incomingEnabled: true } };
  const onSave = jest.fn(async input => ({ ...input, webhookToken: 'replacement-key' }));
  render(<PartnerWebhooks partner={saved} onSave={onSave} />);
  await user.click(screen.getByRole('button', { name: 'Replace webhook access key' }));
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ revision: 3, rotateWebhookToken: true, webhook: saved.webhook }), saved);
  expect(await screen.findByLabelText('Webhook access key')).toHaveValue('replacement-key');
});

test('saves an outgoing secret in a masked field and clears the editor after saving', async () => {
  const user = userEvent.setup();
  const onSave = jest.fn(async input => ({ ...partner, webhook: input.webhook, revision: 2, webhookSecretConfigured: true }));
  render(<PartnerWebhooks partner={partner} onSave={onSave} />);
  await user.click(screen.getByRole('button', { name: 'Edit webhooks' }));
  const secret = screen.getByLabelText('Outgoing webhook secret (optional)');
  expect(secret).toHaveAttribute('type', 'password');
  await user.type(secret, 'test-only-outgoing-secret');
  await user.click(screen.getByRole('button', { name: 'Save webhooks' }));
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ webhookSecret: 'test-only-outgoing-secret', revision: 1 }), partner);
  await user.click(screen.getByRole('button', { name: 'Edit webhooks' }));
  expect(screen.getByLabelText('Outgoing webhook secret (optional)')).toHaveValue('');
});

test('blank keeps a saved outgoing secret while explicit removal sends a separate flag', async () => {
  const user = userEvent.setup();
  const saved = { ...partner, webhookSecretConfigured: true };
  const onSave = jest.fn(async () => saved);
  render(<PartnerWebhooks partner={saved} onSave={onSave} />);
  await user.click(screen.getByRole('button', { name: 'Edit webhooks' }));
  expect(screen.getByLabelText('Outgoing webhook secret (optional)')).toHaveValue('');
  await user.click(screen.getByRole('button', { name: 'Save webhooks' }));
  expect(onSave.mock.calls[0][0]).not.toHaveProperty('webhookSecret');
  expect(onSave.mock.calls[0][0]).not.toHaveProperty('clearWebhookSecret');
  await user.click(screen.getByRole('button', { name: 'Edit webhooks' }));
  await user.click(screen.getByRole('checkbox', { name: 'Remove saved outgoing webhook secret' }));
  expect(screen.getByLabelText('Outgoing webhook secret (optional)')).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Save webhooks' }));
  expect(onSave.mock.calls[1][0].clearWebhookSecret).toBe(true);
  expect(onSave.mock.calls[1][0]).not.toHaveProperty('webhookSecret');
});
