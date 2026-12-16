import React, { useEffect, useMemo, useState } from 'react';
import Icon from '../../../components/Icon';
import { Badge, EmptyState, Panel, SearchField, SelectField } from '../../../components/ui';
import { easternTime } from '../lol/upcoming';
import { applyLiveOdds, cellText, filterGames, hockeySendGame, sortFutureGames } from './futureGames';
import { useSends } from '../../bets/SendsContext';
import '../lol/lol.css';
import './hockey.css';

const MEN_NCAA = 'NCAA';
const clearSelection = { league: 'ALL', search: '', from: '', to: '', goalieFilters: false, minGames: 1, maxLastGame: 40, filters: {} };

export default function HockeyFutureGames() {
  const { openGame } = useSends();
  const [data, setData] = useState(null);
  const [odds, setOdds] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [selection, setSelection] = useState({ ...clearSelection, league: MEN_NCAA });
  const [sort, setSort] = useState({ key: 'dateTime', direction: 'asc' });
  const [pageSize, setPageSize] = useState('50');
  const [page, setPage] = useState(0);
  const change = (key, value) => { setSelection(current => ({ ...current, [key]: value })); setPage(0); };

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true); setError('');
    (async () => {
      try {
        const response = await fetch('/api/hockey/future-games', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        if (!response.ok) {
          const problem = await response.json().catch(() => ({}));
          throw new Error(response.status === 401 ? 'Your sign-in has expired. Reload the page to sign in again.' : problem.message || 'Unable to load hockey Future Games.');
        }
        const result = await response.json();
        if (!Array.isArray(result.games) || !Array.isArray(result.columns)) throw new Error('The hockey response could not be read.');
        if (active) { setData(result); setPage(0); }
      } catch (failure) {
        if (active && failure.name !== 'AbortError') { setError(failure.message); setData(null); }
      } finally { if (active) setLoading(false); }
    })();
    return () => { active = false; controller.abort(); };
  }, [refresh]);

  useEffect(() => {
    if (!data) return undefined;
    let active = true;
    let timer;
    const controller = new AbortController();
    const poll = async () => {
      try {
        const result = await fetch('/api/hockey/live-odds', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        const snapshot = result.ok ? await result.json() : null;
        if (active) setOdds(snapshot);
      } catch {
        if (active) setOdds(null);
      } finally {
        if (active) timer = window.setTimeout(poll, 60000);
      }
    };
    poll();
    return () => { active = false; controller.abort(); window.clearTimeout(timer); };
  }, [data]);

  const gamesWithOdds = useMemo(() => applyLiveOdds(data?.games || [], odds), [data, odds]);
  const leagueOptions = useMemo(() => {
    const publishedLeagues = (data?.games || []).map(row => row.leagueName).filter(Boolean);
    const leagues = [...new Set([MEN_NCAA, ...publishedLeagues])].sort();
    return [{ value: 'ALL', label: 'All leagues' }, ...leagues.map(value => ({ value, label: value === MEN_NCAA ? 'NCAA (Men)' : value }))];
  }, [data]);
  const visible = useMemo(() => sortFutureGames(filterGames(gamesWithOdds, data?.columns || [], selection), data?.columns.find(column => column.key === sort.key), sort.direction), [data, gamesWithOdds, selection, sort]);
  const totalPages = Math.max(1, Math.ceil(visible.length / Number(pageSize)));
  const currentPage = Math.min(page, totalPages - 1);
  const pageRows = visible.slice(currentPage * Number(pageSize), (currentPage + 1) * Number(pageSize));
  const gameCount = useMemo(() => new Set(visible.map(row => row.id)).size, [visible]);

  const selectGame = row => openGame(hockeySendGame(row, data?.source?.updatedAt));

  return <Panel>
    <div className="panel-controls lol-controls hockey-controls">
      <div className="filter-row">
        <Badge tone={data && !loading ? 'green' : 'neutral'}>{loading ? 'Loading…' : data ? 'Database connected' : 'Data unavailable'}</Badge>
        <button className="button button-secondary" disabled={loading} onClick={() => setRefresh(value => value + 1)}><Icon name="refresh" size={16} />Refresh data</button>
        <SelectField label="League" value={selection.league} onChange={value => change('league', value)} options={leagueOptions} />
        <label className="hockey-field">From (ET)<input type="date" value={selection.from} onChange={event => change('from', event.target.value)} /></label>
        <label className="hockey-field">Through (ET)<input type="date" value={selection.to} onChange={event => change('to', event.target.value)} /></label>
        <label className="lol-checkbox"><input type="checkbox" checked={selection.goalieFilters} onChange={event => change('goalieFilters', event.target.checked)} />Use goalie filters (both teams)</label>
        <label className="hockey-field">Minimum goalie games<input type="number" min="0" value={selection.minGames} disabled={!selection.goalieFilters} onChange={event => change('minGames', event.target.value)} /></label>
        <label className="hockey-field">Maximum days since last game<input type="number" min="0" value={selection.maxLastGame} disabled={!selection.goalieFilters} onChange={event => change('maxLastGame', event.target.value)} /></label>
      </div>
      <div className="filter-row">
        <SearchField label="Search hockey games" placeholder="Search teams, goalies, games…" value={selection.search} onChange={value => change('search', value)} />
        <SelectField label="Rows per page" value={pageSize} onChange={value => { setPageSize(value); setPage(0); }} options={['25', '50', '100', '200'].map(value => ({ value, label: value }))} />
        <button className="button button-secondary" onClick={() => { setSelection(clearSelection); setPage(0); }}>Clear filters</button>
      </div>
    </div>
    {error ? <div role="alert"><EmptyState icon="link" title="Future Games unavailable" description={error} /></div>
      : loading ? <div role="status"><EmptyState icon="hockey" title="Loading Future Games" description="Reading the latest published hockey outputs." /></div>
        : <>
          <div className="table-scroll lol-table-scroll" role="region" aria-label="Hockey Future Games table" tabIndex={0}>
            <table className="data-table lol-table hockey-table"><thead>
              <tr>{data.columns.map(column => <th key={column.key} scope="col" aria-sort={sort.key === column.key ? sort.direction === 'asc' ? 'ascending' : 'descending' : 'none'}><button onClick={() => setSort(current => ({ key: column.key, direction: current.key === column.key && current.direction === 'asc' ? 'desc' : 'asc' }))}>{column.label}{sort.key === column.key ? sort.direction === 'asc' ? ' ↑' : ' ↓' : ''}</button></th>)}</tr>
              <tr className="lol-column-filters">{data.columns.map(column => <th key={column.key}><input aria-label={`Filter ${column.label}`} value={selection.filters[column.key] || ''} onChange={event => change('filters', { ...selection.filters, [column.key]: event.target.value })} /></th>)}</tr>
            </thead><tbody>{pageRows.map((row, index) => <tr key={`${currentPage}-${index}`} className="game-select-row" onClick={event => { if (!event.target.closest('a, button, input')) selectGame(row); }}>{data.columns.map(column => <td key={column.key} className={`${['text', 'date'].includes(column.type) ? '' : 'lol-numeric'} ${column.type === 'edge' && row[column.key] >= 0.05 ? 'hockey-edge-strong' : column.type === 'edge' && row[column.key] >= 0.02 ? 'hockey-edge' : ''}`}>{column.key === 'homeTeamName' ? <button className="game-market-button" type="button" aria-label={`Select markets for ${row.homeTeamName} vs ${row.visitingTeamName}`} onClick={() => selectGame(row)}>{cellText(row, column) || '—'}</button> : cellText(row, column) || '—'}</td>)}</tr>)}
              {!visible.length && <tr><td colSpan={data.columns.length}><EmptyState icon="hockey" title="No matching games" description="Adjust your filters or refresh after the next model publication." /></td></tr>}
            </tbody></table>
          </div>
          <div className="lol-pagination"><span>{gameCount.toLocaleString()} games · {visible.length.toLocaleString()} goalie scenarios</span><div><button className="button button-secondary" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</button><span>Page {currentPage + 1} of {totalPages}</span><button className="button button-secondary" disabled={currentPage + 1 >= totalPages} onClick={() => setPage(currentPage + 1)}>Next</button></div></div>
          <div className="lol-pagination lol-source"><span>Published: {easternTime(data.source?.updatedAt)} · Model export: {easternTime(data.source?.fileModifiedAt)}</span><span>{odds?.publishedAt ? `Sportsbook odds published ${easternTime(odds.publishedAt)}` : odds?.enabled === false ? 'Sportsbook odds from model export' : 'Fresh sportsbook odds are unavailable'}</span><span>Edges shown in percentage points</span></div>
        </>}
  </Panel>;
}
