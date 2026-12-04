import React, { useCallback, useEffect, useState } from 'react';
import { InfoNote, Panel } from '../../components/ui';
import './currency.css';

async function request(options = {}) {
  const response = await fetch('/api/currency-conversion', { credentials: 'same-origin', cache: 'no-store', ...options,
    headers: { 'Content-Type': 'application/json', 'X-Betting-Hub': 'currency-conversion' } });
  const result = await response.json();
  if (!response.ok || !result.settings) throw new Error(result.message || 'Unable to load or save the conversion rate.');
  return result.settings;
}

export default function CurrencyConversionPage() {
  const [settings, setSettings] = useState(null);
  const [rate, setRate] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const refresh = useCallback(async signal => {
    setLoading(true); setError(''); setNotice('');
    try {
      const next = await request({ signal });
      if (!signal?.aborted) { setSettings(next); setRate(next.cadUsdRate == null ? '' : String(next.cadUsdRate)); }
    } catch (failure) { if (!signal?.aborted) setError(failure.message); }
    finally { if (!signal?.aborted) setLoading(false); }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);
  async function save(event) {
    event.preventDefault(); setSaving(true); setError(''); setNotice('');
    try {
      const next = await request({ method: 'PATCH', body: JSON.stringify({ cadUsdRate: rate, revision: settings.revision }) });
      setSettings(next); setRate(String(next.cadUsdRate)); setNotice('CAD→USD rate saved for new submissions.');
    } catch (failure) { setError(failure.message); }
    finally { setSaving(false); }
  }
  const savedAt = settings?.updatedAt && new Date(settings.updatedAt).toLocaleString('en-US', {
    timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short',
  });
  return <>
    <div className="currency-heading"><div><h1>Currency Conversion</h1><p>Manual CAD→USD rate for reported bet risk.</p></div>
      <button type="button" className="button button-secondary" disabled={loading || saving} onClick={() => { void refresh(); }}>Refresh rate</button></div>
    <Panel title="Canadian dollars → US dollars">
      <form className="currency-form" onSubmit={save}>
        <div className="currency-rate"><span>1 CAD =</span><label htmlFor="cad-usd-rate">USD per 1 CAD<input id="cad-usd-rate" type="number" min="0.000001" max="999999.999999" step="0.000001" required
          value={rate} disabled={!settings || loading || saving} onChange={event => { setRate(event.target.value); setNotice(''); }} /></label><span>USD</span>
          <button type="submit" className="button button-primary" disabled={!settings || loading || saving || !rate || Number(rate) === settings.cadUsdRate}>{saving ? 'Saving…' : 'Save rate'}</button></div>
        <p>{savedAt ? 'Last updated: ' + savedAt + ' ET' : 'No CAD→USD rate saved yet.'}</p>
        {settings?.cadUsdRate != null && <p>CAD$1,000.00 = US${(1000 * settings.cadUsdRate).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>}
      </form>
    </Panel>
    {loading && <p role="status">Loading conversion rate…</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="sends-error">{error}</p>}
    <InfoNote>USD is the default. Only the exact marker CAD$ anywhere in a submitted message makes its reported risk Canadian dollars. The rate is saved when the message arrives; existing bets keep their saved conversion.</InfoNote>
    <InfoNote>Confirms, P/L, partner splits, and balances use USD. CAD submissions received without a saved rate need manual entry of the USD risk in Confirms.</InfoNote>
  </>;
}
