import { Router } from 'express';
import { requireStaff, requireStaffPermission } from '../../middleware/auth.js';
import {
  listTenants,
  createTenant,
  getTenant,
  changeTenantStatus,
  issueWriteGrant,
  revokeWriteGrant,
  reissueTenantOwnerInvite,
  requirePlatformOwner,
} from '../controllers/platformTenantsController.js';
import { listDomains, verifyDns, refreshTls } from '../controllers/platformDomainsController.js';
import { getScopeGates, getCapacity } from '../controllers/platformSystemController.js';
import { listPlatformStaff } from '../controllers/platformStaffController.js';
import {
  listPartners,
  createPartner,
  getPartner,
  updatePartner,
} from '../controllers/platformPartnersController.js';
import {
  getCrossTenantReportHandler,
  getSportsbookReportHandler,
  getPartnerBalancesReportHandler,
  exportCrossTenantCsvHandler,
  exportSportsbookCsvHandler,
} from '../controllers/platformReportsController.js';
import {
  listOperatorFeePlans,
  createOrUpdateFeePlan,
  listStatements,
  getStatement,
  generateStatementsHandler,
  issueStatementHandler,
  addAdjustmentHandler,
  voidStatementHandler,
  exportStatementCsvHandler,
} from '../controllers/platformBillingController.js';
import {
  listProviderFeeSchedules,
  createProviderFeeSchedule,
  closeProviderFeeSchedule,
} from '../controllers/providerFeeSchedulesController.js';
import {
  listNgrDefinitions,
  getNgrDefinition,
  createNgrDefinition,
  updateNgrDefinition,
  createNewVersion,
} from '../controllers/platformNgrController.js';
import {
  getPlatformPolicy,
  putPlatformPolicy,
  getJurisdictionPolicy,
  putJurisdictionPolicy,
  getTenantEffectivePolicy,
  putTenantJurisdictions,
  getGeoTrustSettings,
  putGeoTrustSettings,
} from '../controllers/platformComplianceController.js';
import { validate } from '../../middleware/validate.js';
import { getPlatformScreeningSettings, putPlatformScreeningSettings } from '../controllers/platformScreeningController.js';
import { writePolicySchema, tenantJurisdictionsSchema, geoTrustSettingsSchema } from '../../validators/compliance.js';

const TENANTS_MANAGE = 'platform:tenants:manage';
const ROLES_MANAGE = 'platform:roles:manage';
const PARTNERS_MANAGE = 'platform:partners:manage';
const REPORTS_READ = 'platform:reports:read';
const BILLING_READ = 'platform:billing:read';
const BILLING_MANAGE = 'platform:billing:manage';

export function createPlatformRouter(extensionRegistry) {
  const router = Router();

  router.use(requireStaff('platform'));
  if (extensionRegistry) {
    const modules = Router();
    extensionRegistry.mount(modules, 'platformRoutes');
    router.use('/modules', requireStaffPermission(TENANTS_MANAGE), modules);
  }

  router.get('/system/scope-gates', requireStaffPermission(TENANTS_MANAGE), getScopeGates);
  router.get('/system/capacity', requireStaffPermission(TENANTS_MANAGE), getCapacity);
  router.get('/tenants', requireStaffPermission(TENANTS_MANAGE), listTenants);
  router.post('/tenants', requireStaffPermission(TENANTS_MANAGE), createTenant);
  router.get('/tenants/:id', requireStaffPermission(TENANTS_MANAGE), getTenant);
  router.patch('/tenants/:id/status', requireStaffPermission(TENANTS_MANAGE), changeTenantStatus);
  router.post('/tenants/:id/write-grants', requireStaffPermission(TENANTS_MANAGE), requirePlatformOwner, issueWriteGrant);
  router.delete('/tenants/:id/write-grants/:grantId', requireStaffPermission(TENANTS_MANAGE), requirePlatformOwner, revokeWriteGrant);
  router.post('/tenants/:id/owner-invite', requireStaffPermission(TENANTS_MANAGE), reissueTenantOwnerInvite);
  router.get('/tenants/:id/domains', requireStaffPermission(TENANTS_MANAGE), listDomains);
  router.post('/tenants/:id/domains/:domainId/verify-dns', requireStaffPermission(TENANTS_MANAGE), verifyDns);
  router.post('/tenants/:id/domains/:domainId/sync-tls', requireStaffPermission(TENANTS_MANAGE), refreshTls);
  router.get('/domains', requireStaffPermission(TENANTS_MANAGE), listDomains);
  router.get('/staff', requireStaffPermission(ROLES_MANAGE), listPlatformStaff);
  router.get('/partners', requireStaffPermission(PARTNERS_MANAGE), listPartners);
  router.post('/partners', requireStaffPermission(PARTNERS_MANAGE), createPartner);
  router.get('/partners/:id', requireStaffPermission(PARTNERS_MANAGE), getPartner);
  router.patch('/partners/:id', requireStaffPermission(PARTNERS_MANAGE), updatePartner);
  router.get('/billing/plans', requireStaffPermission(BILLING_READ), listOperatorFeePlans);
  router.post('/billing/plans', requireStaffPermission(BILLING_MANAGE), createOrUpdateFeePlan);
  router.get('/billing/provider-fee-schedules', requireStaffPermission(BILLING_READ), listProviderFeeSchedules);
  router.post('/billing/provider-fee-schedules', requireStaffPermission(BILLING_MANAGE), createProviderFeeSchedule);
  router.post('/billing/provider-fee-schedules/:id/close', requireStaffPermission(BILLING_MANAGE), closeProviderFeeSchedule);
  router.get('/billing/ngr-definitions', requireStaffPermission(BILLING_READ), listNgrDefinitions);
  router.post('/billing/ngr-definitions', requireStaffPermission(BILLING_MANAGE), createNgrDefinition);
  router.get('/billing/ngr-definitions/:id', requireStaffPermission(BILLING_READ), getNgrDefinition);
  router.put('/billing/ngr-definitions/:id', requireStaffPermission(BILLING_MANAGE), updateNgrDefinition);
  router.post('/billing/ngr-definitions/:id/versions', requireStaffPermission(BILLING_MANAGE), createNewVersion);
  router.get('/billing/statements', requireStaffPermission(BILLING_READ), listStatements);
  router.get('/billing/statements/:id', requireStaffPermission(BILLING_READ), getStatement);
  router.post('/billing/statements/generate', requireStaffPermission(BILLING_MANAGE), generateStatementsHandler);
  router.post('/billing/statements/:id/issue', requireStaffPermission(BILLING_MANAGE), issueStatementHandler);
  router.post('/billing/statements/:id/adjustments', requireStaffPermission(BILLING_MANAGE), addAdjustmentHandler);
  router.post('/billing/statements/:id/void', requireStaffPermission(BILLING_MANAGE), voidStatementHandler);
  router.get('/billing/statements/:id/export', requireStaffPermission(BILLING_READ), exportStatementCsvHandler);

  // Compliance policy levels (T2.3, ADR D6). Same permission as operator control.
  router.get('/compliance/platform-policy', requireStaffPermission(TENANTS_MANAGE), getPlatformPolicy);
  router.put('/compliance/platform-policy', requireStaffPermission(TENANTS_MANAGE), validate(writePolicySchema), putPlatformPolicy);
  router.get('/compliance/jurisdictions/:jurisdictionId/policy', requireStaffPermission(TENANTS_MANAGE), getJurisdictionPolicy);
  router.put('/compliance/jurisdictions/:jurisdictionId/policy', requireStaffPermission(TENANTS_MANAGE), validate(writePolicySchema), putJurisdictionPolicy);
  router.get('/compliance/tenants/:id/policy', requireStaffPermission(TENANTS_MANAGE), getTenantEffectivePolicy);
  router.put('/compliance/tenants/:id/jurisdictions', requireStaffPermission(TENANTS_MANAGE), validate(tenantJurisdictionsSchema), putTenantJurisdictions);
  // Geo-block platform setting: is the country header trusted (the mode and the lists are policy rules).
  router.get('/compliance/geo-settings', requireStaffPermission(TENANTS_MANAGE), getGeoTrustSettings);
  router.put('/compliance/geo-settings', requireStaffPermission(TENANTS_MANAGE), validate(geoTrustSettingsSchema), putGeoTrustSettings);
  // Wallet screening: the platform's own optional provider (the mode is the policy rule walletScreening).
  router.get('/compliance/screening-settings', requireStaffPermission(TENANTS_MANAGE), getPlatformScreeningSettings);
  router.put('/compliance/screening-settings', requireStaffPermission(TENANTS_MANAGE), putPlatformScreeningSettings);

  router.get('/reports/cross-tenant', requireStaffPermission(REPORTS_READ), getCrossTenantReportHandler);
  router.get('/reports/sportsbook-odds', requireStaffPermission(REPORTS_READ), getSportsbookReportHandler);
  router.get('/reports/cross-tenant/export', requireStaffPermission(REPORTS_READ), exportCrossTenantCsvHandler);
  router.get('/reports/sportsbook-odds/export', requireStaffPermission(REPORTS_READ), exportSportsbookCsvHandler);
  router.get('/reports/partner-balances', requireStaffPermission(REPORTS_READ), getPartnerBalancesReportHandler);
  router.get('/reports/commercial-balances', requireStaffPermission(REPORTS_READ), getPartnerBalancesReportHandler);

  return router;
}
