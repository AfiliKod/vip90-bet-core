import Tenant from '../../models/Tenant.js';
import Domain from '../../models/Domain.js';
import { extensions } from '../../extensions/index.js';

// Modules whose content provider must approve each operator in writing (K22).
export const PROVIDER_APPROVAL_MODULES = ['casino-content', 'igames'];

/**
 * @param {any} tenantId
 * @param {{ registry?: { goLiveGates(tenant: object): Array } }} [options] — the extension registry (tests)
 */
export async function evaluateGoLiveChecklist(tenantId, { registry = extensions } = {}) {
  const tenant = await Tenant.findById(tenantId);
  if (!tenant) throw new Error('Tenant not found');

  const primaryDomain = await Domain.findOne({ tenantId, isPrimary: true });

  const gates = {
    legalEntity: {
      passed: Boolean(tenant.legalEntity?.name && tenant.legalEntity?.registrationNo && tenant.legalEntity?.address),
      detail: tenant.legalEntity?.name ? 'Configured' : 'Missing legal entity details',
    },
    providerApproval: (() => {
      // K22: only tenants entitled to a provider-approved module need it.
      const modules = tenant.entitlements?.modules || [];
      const required = modules.some((m) => PROVIDER_APPROVAL_MODULES.includes(m));
      if (!required) return { passed: true, required: false, detail: 'Not required (no casino content module)' };
      const approved = Boolean(tenant.providerApproval?.approved && tenant.providerApproval?.documentRef);
      return {
        passed: approved,
        required: true,
        detail: approved ? `Approved (${tenant.providerApproval.documentRef})` : 'Awaiting written provider approval',
      };
    })(),
    pspSandbox: {
      passed: Boolean(tenant.checklist?.pspVerified),
      detail: tenant.checklist?.pspVerified ? 'Verified' : 'PSP sandbox deposit/withdrawal test pending',
    },
    kycWebhook: {
      passed: Boolean(tenant.checklist?.kycVerified),
      detail: tenant.checklist?.kycVerified ? 'Verified' : 'KYC webhook endpoint unverified',
    },
    emailSending: {
      passed: Boolean(tenant.checklist?.emailVerified),
      detail: tenant.checklist?.emailVerified ? 'Verified' : 'Email sender test unverified',
    },
    domainTls: {
      passed: Boolean(primaryDomain?.verifiedAt && primaryDomain?.tls?.status === 'active'),
      detail: primaryDomain?.verifiedAt ? 'DNS and TLS active' : 'DNS TXT verification or TLS pending',
    },
  };

  // Installed modules the tenant is entitled to add their own gates (`goLiveGates`), reported as
  // `<module>.<gate>`; a gate that throws fails closed. They also gate suspended → active.
  const plainTenant = tenant.toObject ? tenant.toObject() : tenant;
  for (const gate of registry.goLiveGates(plainTenant)) {
    let result;
    try {
      result = await gate.evaluate(plainTenant);
    } catch (error) {
      result = { passed: false, detail: `Gate check failed: ${error?.message || error}` };
    }
    gates[gate.gate] = {
      passed: result?.passed === true,
      ...(result?.required !== undefined ? { required: Boolean(result.required) } : {}),
      detail: String(result?.detail ?? ''),
      module: gate.module,
    };
  }

  const allPassed = Object.values(gates).every((gate) => gate.passed);
  return { tenantId, allPassed, gates };
}