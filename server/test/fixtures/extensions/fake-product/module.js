import express from 'express';

export const events = [];
const raw = express.Router();
raw.post('/', express.raw({ type: 'application/json' }), (req, res) => {
  res.json({ raw: req.body.toString('utf8'), tenantId: req.tenant.id });
});
const routes = express.Router();
routes.get('/', (req, res) => res.json({ tenantId: req.tenant.id, extension: true }));
routes.post('/', (req, res) => res.json({ parsed: req.body }));
const profile = express.Router();
profile.get('/extension', (req, res) => res.json({ tenantId: req.tenant.id, profile: true }));

export default {
  key: 'nc',
  productMode: () => ({ mode: 'noncustodial', disabledApiPrefixes: ['/api/bank', '/api/admin/igames'] }),
  rawBodyRoutes: [{ path: '/api/extension/callback', router: raw }],
  routes: [{ path: '/api/extension', router: routes }],
  profileRoutes: profile,
  jobs: {
    start(context) { events.push(['start', context]); return 'fixture-handle'; },
    stop(handle, context) { events.push(['stop', handle, context]); },
  },
};
