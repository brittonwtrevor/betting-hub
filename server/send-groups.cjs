const { randomUUID } = require('node:crypto');
const { mysqlOptions } = require('./lol.cjs');
const invalid = (message, status = 400) => Object.assign(new Error(message), { status });

function createSendGroupsService({ env = process.env, createPool, partnersService, makeId = randomUUID } = {}) {
  let pool, schema;
  async function database() {
    if (!pool) pool = (createPool || require('mysql2/promise').createPool)(mysqlOptions(env));
    if (!schema) schema = pool.query(`CREATE TABLE IF NOT EXISTS hub_send_groups (
      id VARCHAR(36) PRIMARY KEY, name VARCHAR(100) NOT NULL, partner_ids JSON NOT NULL,
      revision INT NOT NULL DEFAULT 1, UNIQUE KEY send_group_names (name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(error => { schema = null; throw error; });
    await schema;
    return pool;
  }
  const decode = row => ({ id: row.id, name: row.name, partnerIds: typeof row.partner_ids === 'string' ? JSON.parse(row.partner_ids) : row.partner_ids, revision: row.revision });
  return {
    async list() {
      const [rows] = await (await database()).query('SELECT * FROM hub_send_groups ORDER BY name, id');
      return rows.map(decode);
    },
    async save(id, input) {
      if (typeof input?.name !== 'string' || !input.name.trim() || input.name.trim().length > 100) throw invalid('Enter a group name of up to 100 characters.');
      if (!Array.isArray(input.partnerIds) || !input.partnerIds.length || input.partnerIds.length > 100 || input.partnerIds.some(value => typeof value !== 'string')) throw invalid('Select between 1 and 100 partners.');
      const partnerIds = [...new Set(input.partnerIds)];
      const partners = await partnersService.list();
      if (partnerIds.some(value => !partners.some(partner => partner.id === value))) throw invalid('A selected partner no longer exists. Refresh Send Groups.');
      const db = await database();
      const name = input.name.trim();
      try {
        if (id) {
          if (!Number.isInteger(input.revision)) throw invalid('Refresh Send Groups before saving.');
          const [result] = await db.execute('UPDATE hub_send_groups SET name = ?, partner_ids = ?, revision = revision + 1 WHERE id = ? AND revision = ?', [name, JSON.stringify(partnerIds), id, input.revision]);
          if (!result.affectedRows) throw invalid('This group changed or was removed. Refresh Send Groups.', 409);
          return { id, name, partnerIds, revision: input.revision + 1 };
        }
        id = makeId();
        await db.execute('INSERT INTO hub_send_groups (id, name, partner_ids) VALUES (?, ?, ?)', [id, name, JSON.stringify(partnerIds)]);
        return { id, name, partnerIds, revision: 1 };
      } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') throw invalid('A send group with that name already exists.', 409);
        throw error;
      }
    },
    async remove(id, input) {
      if (!Number.isInteger(input?.revision)) throw invalid('Refresh Send Groups before deleting.');
      const [result] = await (await database()).execute('DELETE FROM hub_send_groups WHERE id = ? AND revision = ?', [id, input.revision]);
      if (!result.affectedRows) throw invalid('This group changed or was removed. Refresh Send Groups.', 409);
    },
    async close() { if (pool) await pool.end(); },
  };
}
module.exports = { createSendGroupsService };
