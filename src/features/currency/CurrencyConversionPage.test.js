import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import CurrencyConversionPage from './CurrencyConversionPage';

afterEach(() => { delete global.fetch; });

test('saves the manual CAD rate, restores it on remount, and explains the exact marker and future submission rule', async () => {
  let settings = { cadUsdRate: null, revision: 1, updatedAt: null };
  global.fetch = jest.fn(async (_url, options) => {
    if (options.method === 'PATCH') {
      const body = JSON.parse(options.body);
      expect(body).toEqual({ cadUsdRate: '0.74', revision: 1 });
      expect(options.headers['X-Betting-Hub']).toBe('currency-conversion');
      settings = { cadUsdRate: 0.74, revision: 2, updatedAt: '2026-12-04T17:00:00.000Z' };
    }
    return { ok: true, json: async () => ({ settings }) };
  });
  const first = render(<CurrencyConversionPage />);
  await screen.findByText('No CAD→USD rate saved yet.');
  await waitFor(() => expect(screen.getByLabelText('USD per 1 CAD')).toBeEnabled());
  fireEvent.change(screen.getByLabelText('USD per 1 CAD'), { target: { value: '0.74' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save rate' }));
  await screen.findByText('CAD→USD rate saved for new submissions.');
  expect(screen.getByText('CAD$1,000.00 = US$740.00')).toBeInTheDocument();
  expect(screen.getByText(/Only the exact marker CAD\$/)).toBeInTheDocument();
  expect(screen.getByText(/existing bets keep their saved conversion/)).toBeInTheDocument();
  first.unmount();
  render(<CurrencyConversionPage />);
  await waitFor(() => expect(screen.getByLabelText('USD per 1 CAD')).toHaveValue(0.74));
});

test('a stale save preserves the entered rate and offers a refresh instead of reporting success', async () => {
  global.fetch = jest.fn(async (_url, options) => options.method === 'PATCH'
    ? { ok: false, json: async () => ({ message: 'The conversion rate changed on another screen. Refresh before saving.' }) }
    : { ok: true, json: async () => ({ settings: { cadUsdRate: 0.74, revision: 2, updatedAt: null } }) });
  render(<CurrencyConversionPage />);
  await waitFor(() => expect(screen.getByLabelText('USD per 1 CAD')).toBeEnabled());
  fireEvent.change(screen.getByLabelText('USD per 1 CAD'), { target: { value: '0.75' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save rate' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Refresh before saving.');
  expect(screen.getByLabelText('USD per 1 CAD')).toHaveValue(0.75);
  expect(screen.queryByText('CAD→USD rate saved for new submissions.')).not.toBeInTheDocument();
});
