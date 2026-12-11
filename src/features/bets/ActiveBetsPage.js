import React, { useCallback, useEffect, useRef, useState } from 'react';
import { EmptyState, Panel } from '../../components/ui';
import { easternTime, parseDate } from '../sports/lol/upcoming';
import { usePartners } from '../partners/usePartners';
import { useSends } from './SendsContext';
import { formatOdds, gameDescription } from './markets';
import BetFilters, { defaultBetDates, easternBetDay, matchesBetDates, newestDateFirst } from './BetFilters';
import ConfirmsInbox from './ConfirmsInbox';
import RawBetData from './RawBetData';
import SendGroups from './SendGroups';
import useSendGroups from './useSendGroups';
import { easternInput, easternInstant } from './scheduleTime';

const tabs = { sends: 'Sends', groups: 'Send Groups', confirms: 'Confirms', raw: 'Raw Bet Data' };

function WebhookAttemptLog({ delivery }) {
  if (delivery.transport !== 'webhook' || !delivery.attempts?.length) return null;
  return <details className="webhook-attempt-log">
    <summary>Webhook attempt log ({delivery.attempts.length})</summary>
    <ol>{[...delivery.attempts].reverse().map((attempt, index) => <li key={`${attempt.attemptedAt}-${index}`}>
      <p>{easternTime(attempt.attemptedAt)} · {attempt.status} · {attempt.diagnostic?.stage} · {attempt.diagnostic?.code}</p>
      <pre>{JSON.stringify({ deliveryId: delivery.key, ...attempt }, null, 2)}</pre>
    </li>)}</ol>
  </details>;
}

function ManualSendForm({ onCreate, onClose }) {
  const [instructions, setInstructions] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const instructionsField = useRef(null);
  useEffect(() => { instructionsField.current.focus(); }, []);
  async function create(event) {
    event.preventDefault();
    setSaving(true);
    setError('');
    try { await onCreate(instructions); }
    catch (failure) { setError(failure.message); setSaving(false); }
  }
  return <form className="send-card manual-send-form" id="manual-send-form" onSubmit={create}>
    <label htmlFor="new-manual-instructions">Bet instructions</label>
    <textarea ref={instructionsField} id="new-manual-instructions" value={instructions} maxLength={2000} required disabled={saving}
      placeholder="For example, Chiefs -3.5. Play to -110."
      onChange={event => setInstructions(event.target.value)} />
    {error && <p role="alert" className="sends-error">{error}</p>}
    <div className="manual-send-actions">
      <button type="button" className="button button-secondary" disabled={saving} onClick={onClose}>Cancel</button>
      <button type="submit" className="button button-primary" disabled={saving || !instructions.trim()}>
        {saving ? 'Creating…' : 'Create draft & Bet ID'}
      </button>
    </div>
  </form>;
}

function SendCard({ draft, registeredPartners, partnersReady, groups, groupsReady, onSave, onSend, onSchedule, onCancelSchedule, onRemove, selected, onSelect, onEdit, onBusyChange }) {
  const [edited, setEdited] = useState(draft);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [sending, setSending] = useState(false);
  const [scheduledLocal, setScheduledLocal] = useState('');
  const [groupId, setGroupId] = useState('');
  useEffect(() => { setEdited(draft); setDirty(false); onEdit(draft.id, null); }, [draft, onEdit]);
  useEffect(() => {
    onBusyChange(draft.id, busy);
    return () => onBusyChange(draft.id, false);
  }, [draft.id, busy, onBusyChange]);
  const identifies = (partner, id) => partner.id === id || partner.legacyIds?.includes(id);
  const partners = [...registeredPartners, ...edited.recipients.filter(partner => !registeredPartners.some(item => identifies(item, partner.id)))];
  const currentRecipients = () => edited.recipients.map(partner => registeredPartners.find(item => identifies(item, partner.id)) || partner);
  const hasWebhooks = currentRecipients().some(partner => partner.webhook?.enabled);
  const manual = Boolean(draft.manualText);
  const matchup = manual ? 'Manual bet' : `${draft.game.team_a} vs ${draft.game.team_b}`;
  const details = manual ? `Created ${easternTime(draft.createdAt)}` : `${gameDescription(draft.game)} · ${easternTime(draft.game.begin_at)}`;
  const instructionsReady = !manual || Boolean(edited.manualText?.trim());
  const change = next => { setEdited(next); onEdit(draft.id, next); setDirty(true); setSaved(''); };
  const selectedGroup = groups.find(group => group.id === groupId && group.partnerIds.length === edited.recipients.length && group.partnerIds.every(id => edited.recipients.some(partner => partner.id === id)));
  function toggleRecipient(partner, checked) {
    setGroupId('');
    const recipients = checked ? [...edited.recipients, partner] : edited.recipients.filter(item => !identifies(partner, item.id));
    change({ ...edited, recipients });
  }
  function editMarket(id, key, value) { change({ ...edited, markets: edited.markets.map(market => market.id === id ? { ...market, [key]: value } : market) }); }
  async function save(event) {
    event.preventDefault(); setBusy(true); setError('');
    try { const result = await onSave({ ...edited, recipients: currentRecipients() }); setEdited(result); setDirty(false); setSaved('Saved'); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }
  async function remove() {
    setBusy(true); setError('');
    try { await onRemove(draft); }
    catch (failure) { setError(failure.message); setBusy(false); }
  }
  async function send() {
    setBusy(true); setSending(true); setError(''); setSaved('');
    try {
      const result = await onSend({ ...edited, recipients: currentRecipients() });
      setEdited(result); setDirty(false);
      const incomplete = result.deliveries?.some(item => item.status !== 'sent');
      setSaved(incomplete ? 'Check delivery status below.' : result.deliveries?.some(item => item.transport === 'webhook') ? 'Sent to selected Telegram channels and partner webhooks.' : 'Sent to selected Telegram channels.');
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); setSending(false); }
  }
  async function schedule() {
    setBusy(true); setError(''); setSaved('');
    try {
      if (Date.parse(easternInstant(scheduledLocal)) <= Date.now()) throw new Error('Choose a future send time in Eastern time.');
      const result = await onSchedule({ ...edited, recipients: currentRecipients() }, scheduledLocal, selectedGroup);
      setEdited(result); setDirty(false); setScheduledLocal('');
      setSaved('Scheduled. Choose another group and time to add another send.');
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }
  async function cancelSchedule(scheduleId) {
    setBusy(true); setError('');
    try { await onCancelSchedule(draft, scheduleId); setSaved('Scheduled send cancelled.'); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }
  return <article className={`send-card${selected ? ' send-card-selected' : ''}`} aria-label={matchup}>
    <div className="send-card-header"><label className="send-batch-select"><input type="checkbox" checked={selected} disabled={busy} aria-label={`Select bet ${draft.betId || matchup}`} onChange={event => onSelect(draft.id, event.target.checked)} /><span>Select bet</span></label><div className="send-card-title"><h2>{matchup}{draft.betId && <span className="send-bet-id" aria-label={`Bet ID ${draft.betId}`}>{draft.betId}</span>}</h2><p>{details}</p></div><button type="button" className="button button-secondary" disabled={busy} onClick={remove}>Remove card</button></div>
    <form onSubmit={save}>
      <div className="table-scroll"><table className={`data-table send-markets${manual ? ' manual-send-details' : ''}`} aria-label={manual ? 'Manual bet details' : `${matchup} markets`}>
        {!manual && <thead><tr><th>Market</th><th>Total / Line</th><th>Model fair</th><th>Play-to price (American)</th><th><span className="sr-only">Remove market</span></th></tr></thead>}
        <tbody>
        {manual ? <tr className="send-notes"><th scope="row"><label htmlFor={`instructions-${draft.id}`}>Bet instructions</label></th>
          <td><textarea id={`instructions-${draft.id}`} value={edited.manualText} required maxLength={2000} disabled={busy}
            onChange={event => change({ ...edited, manualText: event.target.value })} /></td></tr> :
          edited.markets.map(market => <tr key={market.id}><td>{market.label}</td><td>{market.needsLine ? <input aria-label={`Line for ${market.label}`} inputMode="decimal" maxLength={16} value={market.line} disabled={busy} onChange={event => editMarket(market.id, 'line', event.target.value)} placeholder="Total" /> : market.line || '—'}</td><td>{formatOdds(market.fair)}</td><td><input aria-label={`Play-to price for ${market.label}`} inputMode="text" maxLength={16} value={market.playTo} disabled={busy} onChange={event => editMarket(market.id, 'playTo', event.target.value)} placeholder="+120 or -110" /></td><td><button type="button" className="icon-button" aria-label={`Remove ${market.label}`} disabled={busy || edited.markets.length === 1} onClick={() => change({ ...edited, markets: edited.markets.filter(item => item.id !== market.id) })}>×</button></td></tr>)}
        <tr className="send-card-details">
          <th scope="row">Partners / Telegram groups</th>
          <td colSpan={manual ? 1 : 4}>
            <fieldset disabled={busy || !partnersReady}>
              <legend className="sr-only">Partners / Telegram groups</legend>
              {!!partners.length && <div className="send-recipient-actions">
                <button type="button" className="button button-secondary"
                  disabled={partners.every(partner => edited.recipients.some(item => identifies(partner, item.id)))}
                  onClick={() => { setGroupId(''); change({ ...edited, recipients: partners }); }}>Select all partners</button>
                {groupsReady && groups.map(group => <button key={group.id} type="button" className={`button button-secondary${selectedGroup?.id === group.id ? ' send-group-selected' : ''}`} aria-pressed={selectedGroup?.id === group.id}
                  disabled={group.partnerIds.some(id => !registeredPartners.some(partner => partner.id === id))}
                  onClick={() => { setGroupId(group.id); change({ ...edited, recipients: registeredPartners.filter(partner => group.partnerIds.includes(partner.id)) }); }}>{group.name}</button>)}
                <a href="#/bets?tab=groups">Manage send groups</a>
              </div>}
              {!partners.length && <p><a href="#/partners">Add partners and groups in Partner Accounting →</a></p>}
              {partners.map(partner => {
                const channel = partner.telegramChannel?.trim().toLowerCase();
                const telegramSent = channel && edited.deliveries?.some(delivery => delivery.status === 'sent' &&
                  delivery.transport !== 'webhook' && (delivery.channel?.toLowerCase() === channel || delivery.chatId === channel));
                const webhookSent = !partner.webhook?.enabled || edited.deliveries?.some(delivery => delivery.transport === 'webhook' &&
                  delivery.partnerId === partner.id && delivery.channel === partner.webhook.url && delivery.status === 'sent');
                const sent = telegramSent && webhookSent;
                return <label key={partner.id} className="send-recipient" data-delivery={sent ? 'sent' : 'unsent'}>
                  <input type="checkbox" checked={edited.recipients.some(item => identifies(partner, item.id))} onChange={event => toggleRecipient(partner, event.target.checked)} />
                  <span>{partner.name}<small>{partner.telegramChannel || 'No group added'}{partner.webhook?.enabled && ' · Webhook enabled'}{sent && ' · Sent'}</small></span>
                </label>;
              })}
            </fieldset>
          </td>
        </tr>
        <tr className="send-notes"><th scope="row"><label htmlFor={`notes-${draft.id}`}>Notes</label></th><td colSpan={manual ? 1 : 4}><textarea id={`notes-${draft.id}`} value={edited.notes} maxLength={2000} disabled={busy} onChange={event => change({ ...edited, notes: event.target.value })} /></td></tr>
      </tbody></table></div>
      <div className="send-schedule-controls">
        <label htmlFor={`schedule-${draft.id}`}>Send at (Eastern time)<input id={`schedule-${draft.id}`} type="datetime-local" min={easternInput()} value={scheduledLocal} disabled={busy} onChange={event => setScheduledLocal(event.target.value)} /></label>
        <button type="button" className="button button-secondary" disabled={busy || !scheduledLocal || !edited.recipients.length || !partnersReady || !instructionsReady} onClick={schedule}>Schedule send</button>
        <p>{selectedGroup ? selectedGroup.name : `${edited.recipients.length} selected partners`} · EST / EDT. Saves the current bet and selection for this time. You can close the page afterward.</p>
      </div>
      {!!edited.schedules?.length && <section className="send-schedule-list" aria-label="Scheduled sends">
        <h3>Scheduled sends</h3>
        <p>Use Refresh Sends to check delivery results. Partners who already received the same message will be skipped.</p>
        <ul>{[...edited.schedules].sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt)).map(item => <li key={item.id}>
          <div><strong>{item.groupName}</strong> · {easternTime(item.scheduledAt)} · <strong>{({ pending: 'Scheduled', processing: 'Awaiting delivery confirmation — refresh and check partner chats', sent: 'Sent', failed: 'Failed — check delivery details', uncertain: 'Unconfirmed — check partner chats before retrying', cancelled: 'Cancelled' })[item.status]}</strong>
            <small>{item.snapshot.recipients.map(partner => partner.name).join(', ')}</small>
            {item.error && <p className="sends-error">{item.error}</p>}
            <details><summary>Scheduled bet details</summary><p>{item.snapshot.manualText || item.snapshot.markets.map(market => `${market.label}${market.line ? ` ${market.line}` : ''} · Play to ${market.playTo}`).join('; ')}</p>{item.snapshot.notes && <p>Notes: {item.snapshot.notes}</p>}</details>
          </div>
          {item.status === 'pending' && <button type="button" className="button button-secondary" disabled={busy || dirty} title={dirty ? 'Save changes before cancelling' : undefined} onClick={() => cancelSchedule(item.id)}>Cancel scheduled send</button>}
        </li>)}</ul>
      </section>}
      <div className="send-card-footer"><span>{edited.deliveries?.some(item => item.status === 'sent') ? 'Sent' : 'Draft'}{!manual && ` · ${edited.markets.length} markets`}{draft.game.publishedAt ? ` · Model published ${easternTime(draft.game.publishedAt)}` : ''}</span><div>{dirty && <span>Unsaved changes</span>}{saved && <span role="status">{saved}</span>}<button className="button button-secondary" type="submit" disabled={busy || !dirty || !partnersReady || !instructionsReady}>{busy && !sending ? 'Saving…' : 'Save changes'}</button><button className="button button-primary" type="button" disabled={busy || !edited.recipients.length || !partnersReady || !instructionsReady} onClick={send}>{sending ? 'Sending…' : hasWebhooks ? 'Send bet' : 'Send to Telegram'}</button></div></div>
      {!!edited.deliveries?.length && <ul className="send-deliveries" aria-label={edited.deliveries.some(item => item.transport === 'webhook') ? 'Delivery status' : 'Telegram delivery status'}>{edited.deliveries.map(item => <li key={item.key}>{item.name}{item.transport === 'webhook' && ' · Webhook'} ({item.transport === 'webhook' ? new URL(item.channel).host : item.channel}) · {item.status === 'sent' ? `Sent ${easternTime(item.sentAt)}` : item.status === 'sending' ? 'Awaiting delivery confirmation — refresh and check delivery status.' : item.status === 'uncertain' ? 'Delivery unconfirmed — check the partner chat. This message will not be automatically resent.' : `Failed: ${item.error}`}<WebhookAttemptLog delivery={item} /></li>)}</ul>}
      {error && <p role="alert" className="sends-error">{error}</p>}
    </form>
  </article>;
}
export default function ActiveBetsPage({ tab = 'sends' }) {
  const partnerRegistry = usePartners(tab === 'sends' || tab === 'groups');
  const groupRegistry = useSendGroups(tab === 'sends' || tab === 'groups');
  const { drafts, load, addManual, save, send, schedule, scheduleBatch, cancelSchedule, remove } = useSends();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sendSport, setSendSport] = useState('all');
  const [sendLeague, setSendLeague] = useState('');
  const [sendDates, setSendDates] = useState(null);
  const [confirmFilters, setConfirmFilters] = useState(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [batchGroupId, setBatchGroupId] = useState('');
  const [batchTime, setBatchTime] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchError, setBatchError] = useState('');
  const [batchNotice, setBatchNotice] = useState('');
  const [busyIds, setBusyIds] = useState([]);
  const edits = useRef(new Map());
  const trackEdit = useCallback((id, edited) => {
    if (edited) edits.current.set(id, edited);
    else edits.current.delete(id);
  }, []);
  const trackBusy = useCallback((id, busy) => setBusyIds(current => busy
    ? current.includes(id) ? current : [...current, id]
    : current.includes(id) ? current.filter(value => value !== id) : current), []);
  const selectBet = (id, selected) => {
    setSelectedIds(current => selected ? [...new Set([...current, id])] : current.filter(value => value !== id));
    setBatchNotice('');
  };
  const refresh = useCallback(async () => {
    setLoading(true); setError('');
    try { await load(); } catch (failure) { setError(failure.message); }
    finally { setLoading(false); }
  }, [load]);
  useEffect(() => { if (tab === 'sends') refresh(); }, [refresh, tab]);
  const defaults = defaultBetDates();
  const draftSport = draft => draft.game.sport || 'lol';
  const leagueOptions = [
    { value: '', label: 'All leagues' },
    ...[...new Set([...drafts.filter(draft => sendSport === 'all' || draftSport(draft) === sendSport)
      .map(draft => draft.game.league), sendLeague].filter(Boolean))].sort((a, b) => a.localeCompare(b))
      .map(league => ({ value: league, label: league })),
  ];
  function changeSendSport(sport) {
    setSendSport(sport);
    if (sendLeague && !drafts.some(draft => (sport === 'all' || draftSport(draft) === sport) && draft.game.league === sendLeague)) setSendLeague('');
  }
  async function createManual(instructions) {
    const draft = await addManual(instructions);
    if (sendSport !== 'all' && sendSport !== draft.game.sport) setSendSport('all');
    setSendLeague('');
    if (!matchesBetDates(easternBetDay(parseDate(draft.createdAt)), sendDates ?? defaults)) setSendDates(null);
    setManualOpen(false);
  }
  const draftRows = tab === 'sends' && !loading ? drafts.map(draft => {
    const time = parseDate(draft.manualText ? draft.createdAt : draft.game.begin_at);
    const day = easternBetDay(time);
    return { draft, day, time: time?.toISOString(),
      visible: (sendSport === 'all' || draftSport(draft) === sendSport) &&
        (!sendLeague || draft.game.league === sendLeague) && matchesBetDates(day, sendDates ?? defaults) };
  }).sort((a, b) => newestDateFirst(a.time, b.time)) : [];
  const visibleIds = draftRows.filter(row => row.visible).map(row => row.draft.id);
  const visibleKey = JSON.stringify(visibleIds);
  useEffect(() => {
    const visible = JSON.parse(visibleKey);
    setSelectedIds(current => current.every(id => visible.includes(id)) ? current : current.filter(id => visible.includes(id)));
  }, [visibleKey]);
  const selectedDrafts = draftRows.filter(row => row.visible && selectedIds.includes(row.draft.id)).map(row => row.draft);
  const batchGroup = groupRegistry.groups.find(group => group.id === batchGroupId);
  const batchReady = !loading && !partnerRegistry.loading && !partnerRegistry.error && !groupRegistry.loading && !groupRegistry.error && !busyIds.length && !manualOpen;
  async function queueBatch(event) {
    event.preventDefault();
    setBatchError(''); setBatchNotice('');
    try {
      if (!selectedDrafts.length || selectedDrafts.length > 100) throw new Error('Select between 1 and 100 bets to schedule.');
      if (!batchGroup) throw new Error('Choose a send group for this batch.');
      if (Date.parse(easternInstant(batchTime)) <= Date.now()) throw new Error('Choose a future send time in Eastern time.');
      setBatchBusy(true);
      await scheduleBatch(selectedDrafts.map(draft => edits.current.get(draft.id) || draft), batchTime, batchGroup);
      setBatchNotice(`${selectedDrafts.length} ${selectedDrafts.length === 1 ? 'bet' : 'bets'} scheduled for ${batchGroup.name} at ${easternTime(easternInstant(batchTime))}.`);
      setSelectedIds([]);
      setBatchTime('');
    } catch (failure) { setBatchError(failure.message); }
    finally { setBatchBusy(false); }
  }
  return <fieldset className="sends-page-controls" disabled={batchBusy}>
    <div className="sends-toolbar"><div className="segments" role="tablist" aria-label="Active Bets">{Object.keys(tabs).map(value => <button key={value} type="button" className={`segment${tab === value ? ' active' : ''}`} role="tab" aria-selected={tab === value} aria-controls={`${value}-panel`} id={`${value}-tab`} onClick={() => { window.location.hash = value === 'sends' ? '/bets' : `/bets?tab=${value}`; }}>{tabs[value]}</button>)}</div>{tab === 'sends' && <div className="sends-toolbar-actions">
      <BetFilters sport={sendSport} onSportChange={changeSendSport} league={sendLeague} onLeagueChange={setSendLeague}
        leagueOptions={leagueOptions} dates={sendDates} onDatesChange={setSendDates}
        defaults={defaults} defaultLabel="Today onward" dateLabel="Game dates" days={draftRows.map(row => row.day)} />
      <button type="button" className="button button-primary" aria-expanded={manualOpen} aria-controls={manualOpen ? 'manual-send-form' : undefined}
        disabled={loading || manualOpen} onClick={() => setManualOpen(true)}>Add manual bet</button>
      <button type="button" className="button button-secondary" onClick={() => { void refresh(); void partnerRegistry.reload(); void groupRegistry.reload(); }} disabled={loading || partnerRegistry.loading || manualOpen}>{loading || partnerRegistry.loading ? 'Loading…' : 'Refresh Sends'}</button>
    </div>}</div>
    {tab === 'raw' && <div id="raw-panel" role="tabpanel" aria-labelledby="raw-tab"><RawBetData /></div>}
    {tab === 'groups' && <div id="groups-panel" role="tabpanel" aria-labelledby="groups-tab">
      {partnerRegistry.error && <p role="alert" className="sends-error">{partnerRegistry.error}</p>}
      <SendGroups registry={groupRegistry} partners={partnerRegistry.partners} partnersReady={!partnerRegistry.loading && !partnerRegistry.error} />
    </div>}
    {tab === 'confirms' && <div id="confirms-panel" role="tabpanel" aria-labelledby="confirms-tab"><ConfirmsInbox filters={confirmFilters} onFiltersChange={setConfirmFilters} /></div>}
    {tab === 'sends' && <div id="sends-panel" role="tabpanel" aria-labelledby="sends-tab" className="sends-list">
      {error && <p role="alert" className="sends-error">{error}</p>}
      {partnerRegistry.error && <p role="alert" className="sends-error">{partnerRegistry.error} Refresh Sends to reload partner destinations.</p>}
      {groupRegistry.error && <p role="alert" className="sends-error">{groupRegistry.error} You can still select individual partners.</p>}
      {manualOpen && <ManualSendForm onCreate={createManual} onClose={() => setManualOpen(false)} />}
      {!loading && !!visibleIds.length && <form className="send-batch-bar" aria-label="Schedule selected bets" onSubmit={queueBatch}>
        <div className="send-batch-actions">
          <label className="send-batch-select"><input type="checkbox" aria-label="Select all visible bets" checked={!!visibleIds.length && selectedDrafts.length === visibleIds.length}
            disabled={!batchReady} onChange={event => { setSelectedIds(event.target.checked ? visibleIds : []); setBatchNotice(''); }} /><span>Select all visible bets</span></label>
          <strong>{selectedDrafts.length} {selectedDrafts.length === 1 ? 'bet' : 'bets'} selected</strong>
          {!!selectedDrafts.length && <button type="button" className="button button-secondary" onClick={() => setSelectedIds([])}>Clear selection</button>}
        </div>
        <div className="send-batch-fields">
          <label>Send group<select value={batchGroupId} disabled={!batchReady} onChange={event => setBatchGroupId(event.target.value)} required>
            <option value="">Choose a group</option>
            {groupRegistry.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
          </select></label>
          <label>Batch send at (Eastern time)<input type="datetime-local" min={easternInput()} value={batchTime} disabled={!batchReady} required onChange={event => setBatchTime(event.target.value)} /></label>
          <button type="submit" className="button button-primary" disabled={batchBusy || !batchReady || !selectedDrafts.length || selectedDrafts.length > 100 || !batchGroup || !batchTime}>
            {batchBusy ? 'Scheduling…' : 'Schedule selected bets'}
          </button>
          <a href="#/bets?tab=groups">Manage send groups</a>
        </div>
        <p>Schedule up to 100 bets for one group at the same Eastern time (EST / EDT). Current card edits are included. Each bet keeps its own Bet ID and message.</p>
        {batchGroup && <p>Recipients: {batchGroup.partnerIds.map(id => partnerRegistry.partners.find(partner => partner.id === id)?.name || 'Unavailable partner').join(', ')}</p>}
      </form>}
      {batchError && <p role="alert" className="sends-error">{batchError}</p>}
      {batchNotice && <p role="status" className="send-batch-notice">{batchNotice}</p>}
      {loading ? <p role="status">Loading Sends…</p> : <>
        {draftRows.map(({ draft, visible }) => <div key={draft.id} hidden={!visible}><SendCard draft={draft} registeredPartners={partnerRegistry.partners} partnersReady={!partnerRegistry.loading && !partnerRegistry.error} groups={groupRegistry.groups} groupsReady={!groupRegistry.loading && !groupRegistry.error} onSave={save} onSend={send} onSchedule={schedule} onCancelSchedule={cancelSchedule} onRemove={remove} selected={selectedIds.includes(draft.id)} onSelect={selectBet} onEdit={trackEdit} onBusyChange={trackBusy} /></div>)}
        {!error && !draftRows.some(row => row.visible) && <Panel><EmptyState icon="inbox"
          title={draftRows.length ? 'No Sends match your filters' : 'No Sends drafts yet'}
          description={draftRows.length ? 'Change the sport, league, or date range to see more Sends.' : 'Add a manual bet or select markets from a sports dashboard.'} /></Panel>}
      </>}
    </div>}
  </fieldset>;
}
