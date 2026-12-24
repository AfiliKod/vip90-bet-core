// Test stand-in for client/src/extensions/index.js: one module that moves in-house entries to its own
// play route on a known non-custodial tenant (the shape of the NC module's `gameRoute`).
import { createClientExtensionRegistry } from '../../src/extensions/registry.js';

export const extensions = createClientExtensionRegistry();
extensions.register({
  key: 'channel-fixture',
  gameRoute: (slug, mode) => (mode?.ready && mode.nonCustodial ? `/channel/play/${slug === 'crazywheel' ? 'wheel' : slug}` : null),
});
