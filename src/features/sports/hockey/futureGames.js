import { easternTime, parseDate, sortGames } from '../lol/upcoming';

const dateFormatter = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });

export function hockeySendGame(row, publishedAt) {
  return {
    ...row, sport: 'hockey', game_id: row.id, team_a: row.homeTeamName, team_b: row.visitingTeamName,
    league: row.leagueName, begin_at: row.dateTime, publishedAt: publishedAt || '',
  };
}

export function gameDate(row) {
  const date = parseDate(row.dateTime);
  if (!date) return row.date || '';
  const parts = dateFormatter.formatToParts(date);
  const get = type => parts.find(part => part.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function cellText(row, column) {
  const value = row[column.key];
  if (value == null || value === '') return '';
  if (column.type === 'date') return easternTime(value);
  if (column.type === 'odds') return Number(value) > 0 ? `+${value}` : String(value);
  if (['edge', 'probability'].includes(column.type)) return `${(Number(value) * 100).toFixed(1)}${column.type === 'edge' ? ' pp' : '%'}`;
  if (column.type === 'percent') return `${Number(value).toFixed(1)}%`;
  return String(value);
}

export function filterGames(games, columns, { league = 'ALL', search = '', from = '', to = '', goalieFilters = false, minGames = 1, maxLastGame = 40, filters = {} } = {}) {
  const term = search.trim().toLowerCase();
  return games.filter(row => {
    if (league !== 'ALL' && row.leagueName !== league) return false;
    if ((from || to)) {
      const day = gameDate(row);
      if (!day || (from && day < from) || (to && day > to)) return false;
    }
    if (goalieFilters && ['team', 'opp'].some(side => {
      const n = row[`goalie_${side}_n`], last = row[`goalie_${side}_last_game`];
      return n == null || last == null || Number(n) < Number(minGames) || Number(last) > Number(maxLastGame);
    })) return false;
    return (!term || columns.some(column => cellText(row, column).toLowerCase().includes(term)))
      && columns.every(column => !filters[column.key] || cellText(row, column).toLowerCase().includes(filters[column.key].toLowerCase()));
  });
}

export function sortFutureGames(games, column, direction) {
  return sortGames(games, column && ['edge', 'probability'].includes(column.type) ? { ...column, type: 'number' } : column, direction);
}

const markets = {
  moneyline: ['HomeML', 'AwayML'],
  puckline: ['HomePuckLine', 'HomePuckLineOdds', 'AwayPuckLine', 'AwayPuckLineOdds'],
  total: ['Total', 'OverOdds', 'UnderOdds'],
};
const displayPrices = new Set(['HomeML', 'AwayML', 'HomePuckLineOdds', 'AwayPuckLineOdds', 'OverOdds', 'UnderOdds']);
const modelTotals = [4.5, 5, 5.5, 6, 6.5, 7, 7.5];

function fairProbability(value) {
  if (!Number.isFinite(value) || value === 0) return null;
  return value < 0 ? -value / (100 - value) : 100 / (100 + value);
}

export function applyLiveOdds(games, snapshot, now = Date.now() / 1000) {
  if (snapshot?.enabled === false) return games;
  const published = Date.parse(snapshot?.publishedAt) / 1000;
  const prices = new Map((now - published < 1800 ? snapshot?.prices || [] : []).map(row => [row.id, row]));
  return games.map(game => {
    const row = { ...game, edge_home: null, edge_away: null, edge_over: null, edge_under: null };
    const quote = prices.get(String(game.id));
    const modelStart = Date.parse(game.dateTime) / 1000;
    const starts = Math.min(quote?.start, Number.isFinite(modelStart) ? modelStart : Infinity);
    for (const [market, fields] of Object.entries(markets)) {
      const fresh = starts > now && now - quote?.[`${market}QuotedAt`] < 1800;
      for (const field of fields) row[field] = fresh ? quote[displayPrices.has(field) ? `${field}American` : field] : null;
    }
    const home = fairProbability(row.winoddsfulltime);
    if (row.HomeML !== null && home !== null) {
      row.edge_home = home - 1 / quote.HomeML;
      row.edge_away = 1 - home - 1 / quote.AwayML;
    }
    const line = modelTotals.find(total => Math.abs(total - row.Total) < 1e-8);
    const over = fairProbability(row[`full_game_o${line}`]);
    if (row.OverOdds !== null && over !== null) {
      row.edge_over = over - 1 / quote.OverOdds;
      row.edge_under = 1 - over - 1 / quote.UnderOdds;
    }
    return row;
  });
}
