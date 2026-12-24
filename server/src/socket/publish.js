import Tenant from '../models/Tenant.js';
import { getIO } from '../services/socketEmitter.js';
import { adminRoom, clientsRoom } from '../tenancy/tenantKeys.js';
import { getTenancyMode } from '../config/tenancy.js';

/**
 * `local: true` emits to this instance's own clients only (`io.local`): with several app servers (Redis
 * adapter) a per-instance figure such as the online count must not be broadcast to every instance's clients,
 * or each would show the last instance's number. One server: the same as without it.
 */
export function publishToRoom(room, event, payload, { namespace = null, io = getIO(), local = false } = {}) {
  if (!io) return false;
  const base = namespace ? io.of(namespace) : io;
  const target = local ? (base.local ?? base) : base;
  if (room === null) target.emit(event, payload);
  else target.to(room).emit(event, payload);
  return true;
}

export function publishToTenant(event, payload, {
  tenantId = null, room = 'clients', namespace = null, io = null, local = false,
} = {}) {
  const target = room === 'admin' ? adminRoom(tenantId) : clientsRoom(tenantId);
  return publishToRoom(target, event, payload, { namespace, local, ...(io ? { io } : {}) });
}

export function publishToTenantAdmins(event, payload, { tenantId = null, io = null } = {}) {
  return publishToTenant(event, payload, { tenantId, room: 'admin', ...(io ? { io } : {}) });
}

export async function publishToAllTenants(event, payload, {
  tenants = null, room = 'clients', io = null,
} = {}) {
  const list = tenants || await Tenant.find({ status: 'active' }).select('_id').lean();
  // Single mode before the default tenant exists: broadcast as today.
  if (list.length === 0 && getTenancyMode() === 'single') {
    return publishToRoom(room === 'admin' ? adminRoom(null) : null, event, payload, io ? { io } : {}) ? 1 : 0;
  }
  let sent = 0;
  for (const tenant of list) {
    if (publishToTenant(event, payload, { tenantId: tenant._id, room, ...(io ? { io } : {}) })) sent += 1;
  }
  return sent;
}
