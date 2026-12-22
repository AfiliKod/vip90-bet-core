import mongoose from 'mongoose';

/**
 * Which server process runs a platform-wide singleton job (`scale/jobLease.js`). PLATFORM model: never the
 * tenant plugin; the platform's own leases are not tenant data (per-tenant work keeps its leases in its own
 * tenant-scoped collection, e.g. a product module's job sets).
 *
 * `_id` is the lease key (`platform:schedulers`); `holder` the process id; `expiresAt` is renewed every
 * `JOB_LEASE_RENEW_MS` and set `JOB_LEASE_TTL_MS` ahead on the database clock (`$$NOW`); `epoch` goes up on
 * every acquisition (the fencing token: a process that lost the lease can tell even while it still believes it
 * holds it). Rows are few and small; written only through the native collection (pipeline updates).
 */
const JobLeaseSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  holder: { type: String, required: true },
  expiresAt: { type: Date, required: true },
  epoch: { type: Number, required: true },
}, { versionKey: false, collection: 'jobleases' });

export const JobLease = mongoose.models.JobLease || mongoose.model('JobLease', JobLeaseSchema);
export default JobLease;
