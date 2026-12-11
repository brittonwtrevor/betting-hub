const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSendGroupsService } = require('./send-groups.cjs');

test('send groups persist membership, enforce unique names and reject stale changes and missing partners', async () => {
  const rows = new Map(); let id = 0;
  const pool = {
    async query(sql) { return sql.startsWith('CREATE') ? [] : [[...rows.values()]]; },
    async execute(sql, args) {
      if (sql.startsWith('DELETE')) {
        const row = rows.get(args[0]);
        if (row?.revision !== args[1]) return [{ affectedRows: 0 }];
        rows.delete(args[0]); return [{ affectedRows: 1 }];
      }
      const [name, partner_ids] = sql.startsWith('UPDATE') ? args : args.slice(1);
      if ([...rows.values()].some(row => row.name.toLowerCase() === name.toLowerCase() && row.id !== args[2])) throw Object.assign(new Error('duplicate'), { code: 'ER_DUP_ENTRY' });
      if (sql.startsWith('INSERT')) rows.set(args[0], { id: args[0], name, partner_ids, revision: 1 });
      else {
        const row = rows.get(args[2]);
        if (row?.revision !== args[3]) return [{ affectedRows: 0 }];
        Object.assign(row, { name, partner_ids, revision: row.revision + 1 });
      }
      return [{ affectedRows: 1 }];
    },
  };
  const options = { env: { LOL_DO_DB_HOST: 'db.example', LOL_DO_DB_USER: 'test', LOL_DO_DB_PASSWORD: 'test-only', LOL_DO_DB_NAME: 'test' }, createPool: () => pool, makeId: () => `group-${++id}`, partnersService: { list: async () => [{ id: 'sam' }, { id: 'alex' }] } };
  const service = createSendGroupsService(options);
  const group = await service.save(null, { name: ' Early ', partnerIds: ['sam', 'sam'] });
  assert.deepEqual(group, { id: 'group-1', name: 'Early', partnerIds: ['sam'], revision: 1 });
  assert.deepEqual(await createSendGroupsService(options).list(), [group]);
  await assert.rejects(service.save(null, { name: 'early', partnerIds: ['alex'] }), { status: 409 });
  for (const input of [{ name: '', partnerIds: ['sam'] }, { name: 'Empty', partnerIds: [] }, { name: 'Bad', partnerIds: ['missing'] }]) await assert.rejects(service.save(null, input), { status: 400 });
  const updated = await service.save(group.id, { ...group, name: 'Later', partnerIds: ['sam', 'alex'] });
  assert.equal(updated.revision, 2);
  await assert.rejects(service.save(group.id, group), { status: 409 });
  await assert.rejects(service.remove(group.id, group), { status: 409 });
  await service.remove(updated.id, updated);
  assert.deepEqual(await service.list(), []);
});
