import mongoose from 'mongoose';

// Pending wallet sign-in messages (T9.1 F-8): shared by every process of an install, so a
// message issued by one instance can be used once on any other. `_id` is
// `<tenantId or ''>|<lowercase address>`: the tenant binding is part of the key, so the
// collection is not tenantScoped (the key already isolates operators). A row is consumed with
// one atomic findOneAndDelete on `_id` + the exact message; MongoDB's TTL monitor removes
// expired rows (expiry is also checked on read, the monitor runs about once a minute).
const walletAuthMessageSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  tenantId: { type: String, default: null },
  address: { type: String, required: true },
  nonce: { type: String, required: true },
  message: { type: String, required: true },
  chainId: { type: Number, required: true },
  expiresAt: { type: Date, required: true },
}, { versionKey: false });

walletAuthMessageSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.models.WalletAuthMessage
  || mongoose.model('WalletAuthMessage', walletAuthMessageSchema);
