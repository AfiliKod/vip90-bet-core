import { fileURLToPath } from 'node:url';
import Tenant from '../models/Tenant.js';
import { getCurrentTenantId } from '../tenancy/context.js';
import { getDefaultTenantId } from '../tenancy/defaultTenantId.js';
import { getTenancyMode } from '../config/tenancy.js';
import { createExtensionRegistry } from './registry.js';

export { createExtensionRegistry, custodialProductMode } from './registry.js';
export const extensions = createExtensionRegistry({
  findTenant: id => Tenant.findById(id).select('key entitlements').lean(),
  currentTenantId: () => getCurrentTenantId() || (getTenancyMode() === 'single' ? getDefaultTenantId() : null),
});
let discovery;
/** Boot once, after CORE modules have evaluated; manifests may import CORE services. */
export function discoverExtensions() {
  discovery ??= extensions.discover(fileURLToPath(new URL('../premium/', import.meta.url)));
  return discovery;
}
