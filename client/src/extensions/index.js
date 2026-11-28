import { createClientExtensionRegistry } from './registry.js';
import { registerDictionary } from '../i18n/index.js';
import { registerCustodialFeatures } from '../utils/custodialFeatures.js';

export const extensions = createClientExtensionRegistry({ registerDictionary, registerFeatures: registerCustodialFeatures });
// An empty glob is intentional in public CORE. Only installed manifests enter the build.
const manifests = import.meta.glob('../premium/*/module.{js,jsx}', { eager: true, import: 'default' });
for (const path of Object.keys(manifests).sort()) extensions.register(manifests[path]);
