import React, { useEffect, useState } from 'react';

const defaults = { enabled: false, url: '', incomingEnabled: false, confirmationChannel: '' };

export default function PartnerWebhooks({ partner, onSave, disabled }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(defaults);
  const [revision, setRevision] = useState(partner.revision);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [token, setToken] = useState('');
  const [secret, setSecret] = useState('');
  const [clearSecret, setClearSecret] = useState(false);
  useEffect(() => { setEditing(false); setToken(''); setSecret(''); setClearSecret(false); setError(''); }, [partner.id]);
  const webhook = partner.webhook || defaults;
  const endpoint = `${window.location.origin}/api/webhooks/partners/${encodeURIComponent(partner.id)}/confirms`;
  async function save(event, rotate = false) {
    event.preventDefault(); setSaving(true); setError('');
    try {
      const saved = await onSave({ id: partner.id, name: partner.name, telegramChannel: partner.telegramChannel,
        revision: rotate ? partner.revision : revision, webhook: rotate ? webhook : draft, rotateWebhookToken: rotate,
        ...(!rotate && secret ? { webhookSecret: secret } : {}), ...(!rotate && clearSecret ? { clearWebhookSecret: true } : {}) }, partner);
      if (saved.webhookToken) setToken(saved.webhookToken);
      setSecret(''); setClearSecret(false);
      setEditing(false);
    } catch (failure) { setError(failure.message); }
    finally { setSaving(false); }
  }
  const busy = disabled || saving;
  return <section className="partner-channel" aria-label={`${partner.name} webhook settings`}>
    <div className="partner-channel-summary">
      <div><strong>Webhooks</strong><p>Outgoing bets: {webhook.enabled ? 'Enabled' : 'Disabled'} · Incoming confirmations: {webhook.incomingEnabled ? 'Enabled' : 'Disabled'}{partner.webhookSecretConfigured && ' · Outgoing secret saved'}</p></div>
      <button type="button" className="button button-secondary" disabled={busy} aria-expanded={editing}
        onClick={() => { setDraft({ ...defaults, ...webhook }); setRevision(partner.revision); setEditing(!editing); setSecret(''); setClearSecret(false); setError(''); }}>{editing ? 'Cancel' : 'Edit webhooks'}</button>
    </div>
    {editing && <form className="partner-webhook-form" onSubmit={save}>
      <label><input type="checkbox" checked={draft.enabled} disabled={busy} onChange={event => setDraft({ ...draft, enabled: event.target.checked })} /> Also send bets to this partner’s webhook</label>
      <label>Partner webhook URL<input type="url" placeholder="https://partner.example/bets" value={draft.url} maxLength={2048} required={draft.enabled} disabled={busy}
        onChange={event => setDraft({ ...draft, url: event.target.value })} /></label>
      <label>Outgoing webhook secret (optional)<input type="password" autoComplete="new-password" value={secret} maxLength={1024} disabled={busy || clearSecret}
        placeholder={partner.webhookSecretConfigured ? 'Leave blank to keep the saved secret' : 'Secret value for X-Webhook-Secret'}
        onChange={event => setSecret(event.target.value)} /></label>
      <p>Sends the secret value in the X-Webhook-Secret header. Leave blank to {partner.webhookSecretConfigured ? 'keep the saved secret' : 'send without this header'}. The saved value is hidden.</p>
      {partner.webhookSecretConfigured && <label><input type="checkbox" checked={clearSecret} disabled={busy}
        onChange={event => { setClearSecret(event.target.checked); if (event.target.checked) setSecret(''); }} /> Remove saved outgoing webhook secret</label>}
      <label><input type="checkbox" checked={draft.incomingEnabled} disabled={busy} onChange={event => setDraft({ ...draft, incomingEnabled: event.target.checked })} /> Allow incoming bet confirmations</label>
      <label>Confirmation Telegram channel<input value={draft.confirmationChannel} maxLength={200} disabled={busy} placeholder={partner.telegramChannel || '-100… or @channel'}
        onChange={event => setDraft({ ...draft, confirmationChannel: event.target.value })} /></label>
      <p>Leave the confirmation channel blank to use this partner’s Telegram channel. A private access key is generated when incoming confirmations are first enabled.</p>
      <button type="submit" className="button button-primary" disabled={busy}>{saving ? 'Saving…' : 'Save webhooks'}</button>
    </form>}
    {webhook.incomingEnabled && <div className="partner-webhook-details">
      <label>Incoming webhook endpoint<input readOnly value={endpoint} onFocus={event => event.target.select()} /></label>
      <p>Submit JSON with submissionId, betId, text, and partnerName. partnerName must match this partner’s saved name exactly: {partner.name}. Use a unique submissionId for each fill; reuse it for retries. Authenticate with Authorization: Bearer YOUR_ACCESS_KEY.</p>
      <button type="button" className="button button-secondary" disabled={busy || editing} onClick={event => save(event, true)}>
        {partner.webhookTokenConfigured ? 'Replace webhook access key' : 'Generate webhook access key'}</button>
      <p>Replacing the key immediately invalidates the previous key.</p>
    </div>}
    {token && <div className="partner-webhook-details" role="status">
      <label>Webhook access key<input readOnly value={token} autoComplete="off" onFocus={event => event.target.select()} /></label>
      <p>Copy this key now. It is shown only here and cannot be retrieved after you leave.</p>
      <button type="button" className="button button-secondary" onClick={() => setToken('')}>Hide access key</button>
    </div>}
    {error && <p role="alert" className="sends-error">{error}</p>}
  </section>;
}
