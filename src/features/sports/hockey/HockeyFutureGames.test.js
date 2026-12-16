import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import HockeyFutureGames from './HockeyFutureGames';
import { applyLiveOdds, cellText, filterGames, gameDate, sortFutureGames } from './futureGames';

const columns = [{ key: 'dateTime', label: 'Game time (ET)', type: 'date' }, { key: 'homeTeamName', label: 'Home', type: 'text' }, { key: 'winoddsfulltime', label: 'Home fair ML', type: 'odds' }];
const sample = { id: '1', dateTime: '2026-11-05T01:00:00+0300', leagueName: 'NCAA', homeTeamName: 'Boston University', visitingTeamName: 'Maine', winoddsfulltime: 150, goalie_team_n: 10, goalie_opp_n: 8, goalie_team_last_game: 0, goalie_opp_last_game: 2, team_b2b_type: 'no-b2b', opp_b2b_type: 'road-road' };
afterEach(() => { jest.restoreAllMocks(); });

test('uses Eastern dates across midnight and preserves numeric odds, edges and missing values', () => {
  expect(gameDate(sample)).toBe('2026-11-04');
  expect(cellText(sample, columns[2])).toBe('+150');
  expect(cellText({ edge: 0.07 }, { key: 'edge', type: 'edge' })).toBe('7.0 pp');
  expect(filterGames([sample], columns, { from: '2026-11-04', to: '2026-11-04' })).toHaveLength(1);
  expect(filterGames([sample], columns, { from: '2026-11-05' })).toHaveLength(0);
  expect(filterGames([sample], columns, { goalieFilters: true, minGames: 9 })).toHaveLength(0);
  expect(filterGames([sample], columns, { goalieFilters: true, maxLastGame: 1 })).toHaveLength(0);
  const games = [{ edge: null }, { edge: 0.09 }, { edge: 0.1 }];
  expect(sortFutureGames(games, { key: 'edge', type: 'edge' }, 'desc').map(row => row.edge)).toEqual([0.1, 0.09, null]);
});

test('defaults to men’s NCAA and lets the user change or clear the league', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ columns, games: [sample, { ...sample, id: '2', leagueName: 'OHL', homeTeamName: 'London' }, { ...sample, id: '3', leagueName: 'NCAA (W)', homeTeamName: 'Wisconsin Women' }], source: {} }) });
  render(<HockeyFutureGames />);
  expect(await screen.findByText('Boston University')).toBeInTheDocument();
  const league = screen.getByLabelText('League');
  expect(league).toHaveDisplayValue('NCAA (Men)');
  expect(screen.queryByText('London')).not.toBeInTheDocument();
  expect(screen.queryByText('Wisconsin Women')).not.toBeInTheDocument();
  fireEvent.change(league, { target: { value: 'NCAA (W)' } });
  expect(screen.getByText('Wisconsin Women')).toBeInTheDocument();
  expect(screen.queryByText('Boston University')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Refresh data'));
  expect(await screen.findByText('Wisconsin Women')).toBeInTheDocument();
  expect(league).toHaveValue('NCAA (W)');
  fireEvent.click(screen.getByText('Clear filters'));
  expect(screen.getByText('London')).toBeInTheDocument();
  await waitFor(() => expect(global.fetch.mock.calls.filter(([url]) => url === '/api/hockey/future-games')).toHaveLength(2));
  expect(global.fetch.mock.calls[0][0]).toBe('/api/hockey/future-games');
});

test('shows a useful error and removes old data when a refresh fails', async () => {
  const fetchModels = jest.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ columns, games: [sample] }) }).mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ message: 'Hockey is not published yet.' }) });
  global.fetch = jest.fn(url => url.endsWith('/live-odds') ? Promise.resolve({ ok: true, json: async () => ({ prices: [] }) }) : fetchModels());
  render(<HockeyFutureGames />);
  expect(await screen.findByText('Boston University')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Refresh data'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Hockey is not published yet.');
  expect(screen.queryByText('Boston University')).not.toBeInTheDocument();
});

test('overlays the same AHL quote across goalie scenarios and clears it after puck drop', () => {
  const now = Date.parse('2026-12-16T14:00:00Z') / 1000;
  const games = [{ ...sample, id: '886898', dateTime: '2026-12-16T19:00:00-0500', leagueName: 'AHL', HomeML: -125 },
    { ...sample, id: '886898', goalie_team: 'Second goalie', dateTime: '2026-12-16T19:00:00-0500', leagueName: 'AHL' }];
  const snapshot = { publishedAt: new Date(now * 1000).toISOString(), prices: [{
    id: '886898', start: now + 600, moneylineQuotedAt: now - 60,
    HomeML: 2.03, HomeMLAmerican: 103, AwayML: 1.82, AwayMLAmerican: -122,
  }] };
  const result = applyLiveOdds(games, snapshot, now);
  expect(result.map(row => row.HomeML)).toEqual([103, 103]);
  expect(result[0].edge_home).toBeCloseTo(0.4 - 1 / 2.03, 12);
  expect(applyLiveOdds(games, snapshot, now + 601).map(row => row.HomeML)).toEqual([null, null]);
});
