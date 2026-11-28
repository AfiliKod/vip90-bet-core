// UF-4: sendEmail/sendTestEmail accept replyTo and pass it to the provider in the
// shape each mode expects (Mailtrap API object, SMTP plain string). Without replyTo
// the mail carries no replyTo field at all.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sendEmail, sendTestEmail, _setCreateTransport, _setCreateMailtrapClient,
} from '../src/services/email.js';
import { emailConfig } from '../src/config/emailConfig.js';

const smtpCfg = { host: 'smtp.example.test', port: '587', from: 'noreply@example.com', fromName: 'Example', gatewayEnabled: 'true' };
const mailtrapCfg = { provider: 'mailtrap', token: 'tok-1', from: 'postmaster@example.com', fromName: 'Example', gatewayEnabled: 'true' };

async function withCfg(cfg, fn) {
  const sent = [];
  _setCreateTransport(() => ({ sendMail: async (m) => { sent.push(m); return { messageId: 'm1' }; } }));
  _setCreateMailtrapClient(() => ({ send: async (m) => { sent.push(m); return { messages: [{ email: m.to[0].email }] }; } }));
  const savedGetAll = emailConfig.getAll;
  emailConfig.getAll = async () => cfg;
  try {
    await fn(sent);
  } finally {
    emailConfig.getAll = savedGetAll;
    _setCreateTransport(null);
    _setCreateMailtrapClient(null);
  }
}

describe('sendEmail replyTo', () => {
  test('SMTP: replyTo reaches the transport as a plain address string', () =>
    withCfg(smtpCfg, async (sent) => {
      await sendEmail({ to: 'player@example.com', subject: 's', html: '<p>hi</p>', replyTo: 'asker@example.com' });
      assert.equal(sent.length, 1);
      assert.equal(sent[0].replyTo, 'asker@example.com');
    }));

  test('Mailtrap: replyTo reaches the API as an object', () =>
    withCfg(mailtrapCfg, async (sent) => {
      await sendEmail({ to: 'player@example.com', subject: 's', html: '<p>hi</p>', replyTo: 'asker@example.com' });
      assert.deepEqual(sent[0].replyTo, { email: 'asker@example.com' });
    }));

  test('no replyTo: the mail carries no replyTo field', () =>
    withCfg(smtpCfg, async (sent) => {
      await sendEmail({ to: 'player@example.com', subject: 's', html: '<p>hi</p>' });
      assert.equal('replyTo' in sent[0], false);
    }));

  test('sendTestEmail forwards replyTo through its options', () =>
    withCfg(smtpCfg, async (sent) => {
      await sendTestEmail('admin@example.com', { replyTo: 'ops@example.com' });
      assert.equal(sent.length, 1);
      assert.equal(sent[0].replyTo, 'ops@example.com');
    }));
});