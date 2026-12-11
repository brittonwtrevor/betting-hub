import { useCallback, useEffect, useState } from 'react';

async function request(path = '', method = 'GET', body) {
  const response = await fetch(`/api/send-groups${path}`, {
    method, credentials: 'same-origin', cache: 'no-store',
    ...(body ? { headers: { 'Content-Type': 'application/json', 'X-Betting-Hub': 'sends' }, body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || 'Unable to load or save Send Groups.');
  return data;
}
export default function useSendGroups(enabled) {
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const data = await request();
      if (!Array.isArray(data.groups)) throw new Error('Unable to read Send Groups. Refresh to try again.');
      setGroups(data.groups);
    } catch (failure) { setError(failure.message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { if (enabled) void reload(); }, [enabled, reload]);
  async function save(group) {
    await request(group.id ? `/${encodeURIComponent(group.id)}` : '', group.id ? 'PATCH' : 'POST', group);
    await reload();
  }
  async function remove(group) {
    await request(`/${encodeURIComponent(group.id)}`, 'DELETE', { revision: group.revision });
    await reload();
  }
  return { groups, loading, error, reload, save, remove };
}
