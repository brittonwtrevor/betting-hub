import React, { useState } from 'react';

function GroupForm({ group = { name: '', partnerIds: [] }, partners, onSave, onClose }) {
  const [edited, setEdited] = useState(group);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(event) {
    event.preventDefault(); setBusy(true); setError('');
    try { await onSave(edited); onClose(); }
    catch (failure) { setError(failure.message); setBusy(false); }
  }
  return <form className="send-card send-group-form" onSubmit={save}>
    <h2>{group.id ? 'Edit send group' : 'Create send group'}</h2>
    <label>Group name<input autoFocus required maxLength={100} value={edited.name} disabled={busy} onChange={event => setEdited({ ...edited, name: event.target.value })} /></label>
    <fieldset disabled={busy}><legend>Partners in this group</legend>
      <div className="send-recipient-actions"><button type="button" className="button button-secondary" onClick={() => setEdited({ ...edited, partnerIds: partners.map(partner => partner.id) })}>Select all partners</button></div>
      {partners.map(partner => <label key={partner.id} className="send-recipient">
        <input type="checkbox" checked={edited.partnerIds.includes(partner.id)} onChange={event => setEdited({ ...edited, partnerIds: event.target.checked ? [...edited.partnerIds, partner.id] : edited.partnerIds.filter(id => id !== partner.id) })} />
        <span>{partner.name}<small>{partner.telegramChannel || 'No Telegram channel'}</small></span>
      </label>)}
      {edited.partnerIds.filter(id => !partners.some(partner => partner.id === id)).map(id => <label className="send-recipient" key={id}><input type="checkbox" checked onChange={() => setEdited({ ...edited, partnerIds: edited.partnerIds.filter(value => value !== id) })} />Unavailable partner — remove from group</label>)}
    </fieldset>
    {error && <p role="alert" className="sends-error">{error}</p>}
    <div className="manual-send-actions"><button type="button" className="button button-secondary" disabled={busy} onClick={onClose}>Cancel</button><button className="button button-primary" disabled={busy || !edited.name.trim() || !edited.partnerIds.length}>{busy ? 'Saving…' : 'Save group'}</button></div>
  </form>;
}
export default function SendGroups({ registry, partners, partnersReady }) {
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function remove(group) {
    setBusy(true); setError('');
    try { await registry.remove(group); setDeleting(null); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }
  return <div className="sends-list">
    <div className="sends-toolbar"><p className="send-group-intro">Save partner selections, then choose a group on any Sends card. Schedule each group for its own Eastern send time.</p>
      <button type="button" className="button button-primary" disabled={!partnersReady || registry.loading || !!registry.error || !!editing} onClick={() => setEditing({})}>Create group</button>
      <button type="button" className="button button-secondary" disabled={registry.loading} onClick={registry.reload}>Refresh groups</button>
    </div>
    {registry.error && <p role="alert" className="sends-error">{registry.error}</p>}
    {error && <p role="alert" className="sends-error">{error}</p>}
    {editing && <GroupForm key={editing.id || 'new'} group={editing.id ? editing : undefined} partners={partners} onSave={registry.save} onClose={() => setEditing(null)} />}
    {registry.loading ? <p role="status">Loading send groups…</p> : !registry.error && !registry.groups.length && <p>No send groups yet. Create your first group to reuse a partner selection.</p>}
    {registry.groups.map(group => <article className="send-card" key={group.id} aria-label={`Send group ${group.name}`}>
      <div className="send-card-header"><div><h2>{group.name}</h2><p>{group.partnerIds.map(id => partners.find(partner => partner.id === id)?.name || 'Unavailable partner').join(', ')}</p></div>
        <div className="send-group-actions"><button type="button" className="button button-secondary" disabled={!partnersReady || busy || !!editing} onClick={() => setEditing(group)}>Edit group</button>
          <button type="button" className="button button-secondary" disabled={busy} onClick={() => setDeleting(group.id)}>Delete group</button></div>
      </div>
      {deleting === group.id && <div className="send-group-delete"><p>Delete “{group.name}”? Existing scheduled sends keep their saved recipients.</p><button className="button button-secondary" disabled={busy} onClick={() => setDeleting(null)}>Keep group</button><button className="button button-primary" disabled={busy} onClick={() => remove(group)}>Confirm delete</button></div>}
    </article>)}
  </div>;
}
