/**
 * One app instance for the multi-process wallet sign-in test (T9.1 F-8): its own process,
 * the shared test database (`WALLET_TEST_DB`), single mode with the default tenant bound as
 * boot does. Prints `PORT <n>` once listening; stops on SIGTERM.
 */
import mongoose from 'mongoose';
import { runTenancyBoot } from '../../src/tenancy/defaultTenant.js';
import { createApp } from '../../src/app.js';

await mongoose.connect(process.env.WALLET_TEST_DB);
const boot = await runTenancyBoot();
if (boot.error) throw new Error(boot.error);
const server = createApp().listen(0, '127.0.0.1', () => {
  process.stdout.write(`PORT ${server.address().port}\n`);
});
process.on('SIGTERM', async () => {
  server.close();
  await mongoose.disconnect();
  process.exit(0);
});
