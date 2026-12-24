import { DOMAIN_HOST_RE, splitDomainHost } from '../src/tenancy/domainHost.js';

/**
 * Bring every `Domain.host` to the one stored shape (`tenancy/domainHost.js`): lower case, no scheme, port, path
 * or trailing dot.
 *
 * Tenant resolution matches `req.hostname`, which never carries a port, so a row like `shop.example:8443` (the
 * old schema allowed a port, and the default tenant's boot copied `CLIENT_URL` hosts with theirs) never resolved
 * its tenant. Each such row is rewritten in place (same `_id`, tenant, verification and TLS state). A row whose
 * bare host already belongs to another row (`host` is globally unique), or that is not a host name even without
 * the port, is left unchanged and reported in `conflicts`; an operator resolves it by hand (delete the duplicate
 * or correct the host). Both modes; idempotent; online.
 */
export async function normaliseDomainHosts({ db, logger = console } = {}) {
  const coll = db.collection('domains');
  const conflicts = [];
  let normalised = 0;
  for await (const doc of coll.find({}, { projection: { _id: 1, host: 1, tenantId: 1 } })) {
    const { host } = splitDomainHost(doc.host);
    if (host === doc.host) continue;
    if (!DOMAIN_HOST_RE.test(host)) {
      conflicts.push({ id: String(doc._id), host: doc.host, target: host, reason: 'not-a-host-name' });
      continue;
    }
    const owner = await coll.findOne({ host, _id: { $ne: doc._id } }, { projection: { _id: 1, tenantId: 1 } });
    if (owner) {
      conflicts.push({
        id: String(doc._id), host: doc.host, target: host, reason: 'host-taken',
        ownerId: String(owner._id), sameTenant: String(owner.tenantId) === String(doc.tenantId),
      });
      continue;
    }
    try {
      const r = await coll.updateOne({ _id: doc._id, host: doc.host }, { $set: { host, updatedAt: new Date() } });
      normalised += r.modifiedCount;
    } catch (err) {
      if (err?.code !== 11000) throw err;
      conflicts.push({ id: String(doc._id), host: doc.host, target: host, reason: 'host-taken' });
    }
  }
  for (const c of conflicts) {
    logger.warn?.(`[tenancy] Domain ${c.id} "${c.host}" left unchanged (${c.reason}${c.ownerId ? ` by Domain ${c.ownerId}` : ''}): resolve it by hand`);
  }
  logger.info?.(`[tenancy] ${normalised} Domain host(s) normalised, ${conflicts.length} conflict(s)`);
  return { normalised, conflicts };
}

export default {
  name: 'tenancy-013-domain-host-normalise',
  version: '2.0.1',
  description: 'Normalise Domain hosts to bare lower-case host names (no port: tenant resolution never sees one)',
  async up() {
    const { default: mongoose } = await import('mongoose');
    return normaliseDomainHosts({ db: mongoose.connection.db });
  },
};
