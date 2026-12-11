import React, { createContext, useCallback, useContext, useState } from 'react';
import MarketPicker from './MarketPicker';

const SendsContext = createContext({ openGame: () => {} });
export const useSends = () => useContext(SendsContext);
const draftInput = draft => ({ revision: draft.revision, markets: draft.markets, manualText: draft.manualText, notes: draft.notes, recipients: draft.recipients });
async function request(path = '', method = 'GET', body) {
  const response = await fetch(`/api/send-drafts${path}`, {
    method, credentials: 'same-origin', cache: 'no-store',
    ...(body ? { headers: { 'Content-Type': 'application/json', 'X-Betting-Hub': 'sends' }, body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || (response.status === 401 ? 'Reload the page to sign in again.' : 'Unable to load or save Sends. Please try again.'));
  return data;
}
export function SendsProvider({ children }) {
  const [drafts, setDrafts] = useState([]);
  const [game, setGame] = useState(null);
  const [notice, setNotice] = useState('');
  const closeGame = useCallback(() => setGame(null), []);
  const openGame = useCallback(value => { setGame({ ...value, sport: value.sport || 'lol' }); setNotice(''); }, []);
  const load = useCallback(async () => {
    const data = await request();
    if (!Array.isArray(data.drafts)) throw new Error('Sends returned an unreadable response.');
    setDrafts(data.drafts);
  }, []);
  const replace = useCallback(draft => {
    if (!draft?.id || !Array.isArray(draft.markets)) throw new Error('The draft could not be read. Refresh Sends.');
    setDrafts(current => [draft, ...current.filter(item => item.id !== draft.id)]);
    return draft;
  }, []);
  const add = useCallback(async (marketIds, selectedGame) => {
    const data = await request('', 'POST', { game: selectedGame, marketIds });
    replace(data.draft); setGame(null); setNotice('Markets saved to Sends.');
  }, [replace]);
  const addManual = useCallback(async manualText => {
    const data = await request('', 'POST', { manualText });
    return replace(data.draft);
  }, [replace]);
  const save = useCallback(async draft => {
    const data = await request(`/${encodeURIComponent(draft.id)}`, 'PATCH', draftInput(draft));
    return replace(data.draft);
  }, [replace]);
  const send = useCallback(async draft => {
    const data = await request(`/${encodeURIComponent(draft.id)}/send`, 'POST', draftInput(draft));
    return replace(data.draft);
  }, [replace]);
  const schedule = useCallback(async (draft, scheduledLocal, group) => {
    const data = await request(`/${encodeURIComponent(draft.id)}/schedule`, 'POST', { ...draftInput(draft), scheduledLocal, groupId: group?.id, groupRevision: group?.revision });
    return replace(data.draft);
  }, [replace]);
  const scheduleBatch = useCallback(async (selected, scheduledLocal, group) => {
    const data = await request('/schedule-batch', 'POST', {
      drafts: selected.map(draft => ({ id: draft.id, ...draftInput(draft) })),
      scheduledLocal, groupId: group.id, groupRevision: group.revision,
    });
    if (!Array.isArray(data.drafts) || data.drafts.length !== selected.length ||
      selected.some(draft => !data.drafts.some(item => item?.id === draft.id && Array.isArray(item.markets)))) {
      throw new Error('The batch response could not be read. Refresh Sends to check scheduled sends before retrying.');
    }
    setDrafts(current => current.map(draft => data.drafts.find(item => item.id === draft.id) || draft));
    return data.drafts;
  }, []);
  const cancelSchedule = useCallback(async (draft, scheduleId) => {
    const data = await request(`/${encodeURIComponent(draft.id)}/cancel-schedule`, 'POST', { revision: draft.revision, scheduleId });
    return replace(data.draft);
  }, [replace]);
  const remove = useCallback(async draft => {
    await request(`/${encodeURIComponent(draft.id)}`, 'DELETE', { revision: draft.revision });
    setDrafts(current => current.filter(item => item.id !== draft.id));
  }, []);
  return <SendsContext.Provider value={{ drafts, openGame, load, addManual, save, send, schedule, scheduleBatch, cancelSchedule, remove }}>
    {notice && <div className="sends-notice" role="status">{notice}<a href="#/bets">View Sends →</a><button type="button" aria-label="Dismiss Sends notice" onClick={() => setNotice('')}>×</button></div>}
    {children}
    {game && <MarketPicker game={game} onClose={closeGame} onAdd={add} />}
  </SendsContext.Provider>;
}
