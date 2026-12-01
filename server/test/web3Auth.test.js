import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { ethers } from 'ethers';
import User from '../src/models/User.js';
import { buildSignInMessage, createSignInMessage, issueAuthMessage, getAuthMessage, setAuthNonce, getAuthNonce, consumeAuthNonce, recoverAddress, authenticateWithWallet, linkWalletToUser, unlinkWallet, getUserByWallet, isWalletLinked } from '../src/services/web3Auth.js';

describe('Web3 Auth Service', () => {
  before(async () => {
    // signAccess/signRefresh (controllers/auth.js) bu değişkenleri gerektiriyor —
    // yalnızca .env yüklenmemiş bir ortamda test-özel bir yedek değer atanır.
    process.env.JWT_SECRET ||= 'test-jwt-secret';
    process.env.JWT_REFRESH_SECRET ||= 'test-jwt-refresh-secret';
    await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/betzone_test_web3auth');
  });

  after(async () => {
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await User.deleteMany({});
  });

  describe('sign-in message (T9.1 F-2)', () => {
    const address = '0x1234567890abcdef1234567890abcdef12345678';

    it('is an EIP-4361 message bound to the host, chain, nonce and expiry', () => {
      const now = Date.UTC(2026, 11, 1, 12, 0, 0);
      const issued = createSignInMessage(address, { domain: 'op1.example.test', uri: 'https://op1.example.test', chainId: 421614, siteName: 'Op One', now });
      assert.equal(issued.message, [
        'op1.example.test wants you to sign in with your Ethereum account:',
        '0x1234567890AbcdEF1234567890aBcdef12345678',
        '',
        'Op One hesabınıza giriş yapın. Bu imza işlem göndermez ve ücret doğurmaz.',
        '',
        'URI: https://op1.example.test',
        'Version: 1',
        'Chain ID: 421614',
        `Nonce: ${issued.nonce}`,
        'Issued At: 2026-12-01T12:00:00.000Z',
        'Expiration Time: 2026-12-01T12:05:00.000Z',
      ].join('\n'));
      assert.equal(issued.nonce.length, 32);
      assert.equal(issued.chainId, 421614);
      assert.equal(issued.expiresAt, now + 5 * 60 * 1000);
    });

    it('defaults to chain 1 and keeps every field on one line', () => {
      const message = buildSignInMessage({
        domain: 'a.test\nb.test', uri: 'https://a.test', address, statement: 'Line one\nline two',
        chainId: 1, nonce: 'abcdef12', issuedAt: 'x', expirationTime: 'y',
      });
      assert.equal(message.split('\n')[0], 'a.test b.test wants you to sign in with your Ethereum account:');
      assert.equal(message.split('\n')[3], 'Line one line two');
      assert.match(createSignInMessage(address).message, /\nChain ID: 1\n/);
    });

    it('stores the issued message for the address', async () => {
      const message = await issueAuthMessage(address, { domain: 'op1.example.test' });
      assert.equal(await getAuthMessage(address), message);
      assert.ok(message.includes(`Nonce: ${await getAuthNonce(address)}`));
    });

    it('refuses a signed message that only contains the issued nonce (relayed by another site)', async () => {
      const wallet = ethers.Wallet.createRandom();
      const addr = wallet.address.toLowerCase();
      await issueAuthMessage(addr, { domain: 'op1.example.test' });
      const nonce = await getAuthNonce(addr);
      const relayed = `op2.example.test wants you to sign in with your Ethereum account:\n${wallet.address}\n\nSign in to Op Two\n\nNonce: ${nonce}`;
      await assert.rejects(
        async () => authenticateWithWallet({ address: addr, signature: await wallet.signMessage(relayed), message: relayed }),
        (e) => e.status === 401 && e.code === 'INVALID_NONCE',
      );
      assert.equal(await getAuthNonce(addr), nonce, 'a refused attempt leaves the pending message in place');
    });

    it('refuses a modified issued message, even a one-character change', async () => {
      const wallet = ethers.Wallet.createRandom();
      const addr = wallet.address.toLowerCase();
      const message = await issueAuthMessage(addr, { domain: 'op1.example.test' });
      for (const changed of [message.replace('op1.example.test', 'op2.example.test'), `${message}\n`, message.replace('Chain ID: 1', 'Chain ID: 10')]) {
        await assert.rejects(
          async () => authenticateWithWallet({ address: addr, signature: await wallet.signMessage(changed), message: changed }),
          (e) => e.status === 401 && e.code === 'INVALID_NONCE',
        );
      }
      const ok = await authenticateWithWallet({ address: addr, signature: await wallet.signMessage(message), message });
      assert.equal(ok.user.walletAddress, addr);
      assert.equal(ok.user.walletChainId, 1, 'the issued chain id is stored when the login names none');
    });

    it('refuses an issued message after it expired', async () => {
      const wallet = ethers.Wallet.createRandom();
      const addr = wallet.address.toLowerCase();
      const message = await issueAuthMessage(addr, { domain: 'op1.example.test', now: Date.now() - 6 * 60 * 1000 });
      await assert.rejects(
        async () => authenticateWithWallet({ address: addr, signature: await wallet.signMessage(message), message }),
        (e) => e.status === 401 && e.code === 'INVALID_NONCE',
      );
    });

    it('refuses linking a wallet with a message that is not the issued one', async () => {
      const wallet = ethers.Wallet.createRandom();
      const addr = wallet.address.toLowerCase();
      const user = await User.create({ username: 'f2link', email: 'f2link@example.com', password: 'password123' });
      const message = await issueAuthMessage(addr, { domain: 'op1.example.test' });
      const forged = `Link\nNonce: ${await getAuthNonce(addr)}`;
      await assert.rejects(
        async () => linkWalletToUser({ userId: user._id, address: addr, signature: await wallet.signMessage(forged), message: forged }),
        (e) => e.status === 401 && e.code === 'INVALID_NONCE',
      );
      const linked = await linkWalletToUser({ userId: user._id, address: addr, signature: await wallet.signMessage(message), message, options: { chainId: 421614 } });
      assert.equal(linked.walletAddress, addr);
      assert.equal(linked.walletChainId, 421614);
    });
  });

  describe('nonce management', () => {
    it('should set and get nonce', async () => {
      const address = '0x1234567890abcdef1234567890abcdef12345678';
      const nonce = await setAuthNonce(address);
      
      assert.ok(nonce);
      assert.equal(typeof nonce, 'string');
      assert.equal(nonce.length, 32); // 16 bytes = 32 hex chars
      
      const retrieved = await getAuthNonce(address);
      assert.equal(retrieved, nonce);
    });

    it('should return null for non-existent address', async () => {
      const nonce = await getAuthNonce('0x9999999999999999999999999999999999999999');
      assert.equal(nonce, null);
    });

    it('should consume nonce and remove it', async () => {
      const address = '0x1234567890abcdef1234567890abcdef12345678';
      await setAuthNonce(address);
      
      const consumed = await consumeAuthNonce(address);
      assert.ok(consumed);
      
      const retrieved = await getAuthNonce(address);
      assert.equal(retrieved, null);
    });

    it('should expire nonce after 5 minutes', async () => {
      const address = '0x1234567890abcdef1234567890abcdef12345678';
      await setAuthNonce(address, { now: Date.now() - 6 * 60 * 1000 });
      assert.equal(await getAuthNonce(address), null);
      assert.equal(await getAuthMessage(address), null);
    });
  });

  describe('recoverAddress', () => {
    it('should reject signature with wrong length', async () => {
      try {
        await recoverAddress('test', '0x' + '1'.repeat(128)); // Wrong length
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.ok(err.message.includes('Invalid signature length'));
      }
    });

    it('should reject signature that is too long', async () => {
      try {
        await recoverAddress('test', '0x' + '1'.repeat(132));
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.ok(err.message.includes('Invalid signature length'));
      }
    });
  });

  describe('authenticateWithWallet', () => {
    it('should fail for mismatched address', async () => {
      const address = '0x1234567890abcdef1234567890abcdef12345678';
      await setAuthNonce(address);
      const message = await getAuthMessage(address);
      const signature = '0x' + '2'.repeat(130); // Valid length but invalid signature
      
      try {
        await authenticateWithWallet({ address, signature, message });
        assert.fail('Should have thrown error');
      } catch (err) {
        console.log('DEBUG ERROR:', err.message);
        // ethers throws "invalid v" for this signature format
        assert.ok(err.message.includes('invalid v') || 
                  err.message.includes('invalid signature') || 
                  err.message.includes('Signature verification failed') ||
                  err.message.includes('İmza doğrulanamadı') ||
                  err.message.includes('Geçersiz'));
      }
    });

    it('should fail for invalid nonce', async () => {
      const address = '0x1234567890abcdef1234567890abcdef12345678';
      const message = 'Message without nonce';
      const signature = '0x' + '2'.repeat(130);
      
      try {
        await authenticateWithWallet({ address, signature, message });
        assert.fail('Should have thrown error');
      } catch (err) {
        console.log('DEBUG ERROR 2:', err.message);
        assert.ok(err.message.includes('invalid v') ||
                  err.message.includes('invalid signature') ||
                  err.message.includes('Signature verification failed') ||
                  err.message.includes('İmza doğrulanamadı') ||
                  err.message.includes('Geçersiz'));
      }
    });

    // P6 — daha önce yalnızca hata yolları test ediliyordu, gerçek imzalı
    // mutlu-yol hiç doğrulanmamıştı. Ayrıca P6'nın düzelttiği eksik burada
    // doğrulanıyor: authenticateWithWallet önceden yalnızca accessToken
    // döndürüyordu, refreshToken hiç üretilmiyordu.
    it('should authenticate with a real signed message, create a new user, and return both tokens', async () => {
      const wallet = ethers.Wallet.createRandom();
      const address = wallet.address.toLowerCase();
      const message = await issueAuthMessage(address);
      const signature = await wallet.signMessage(message);

      const result = await authenticateWithWallet({ address, signature, message, options: { walletType: 'metamask', chainId: 1 } });

      assert.equal(result.isNewUser, true);
      assert.equal(result.user.walletAddress, address);
      assert.equal(result.user.walletType, 'metamask');
      assert.ok(typeof result.accessToken === 'string' && result.accessToken.length > 0);
      assert.ok(typeof result.refreshToken === 'string' && result.refreshToken.length > 0);

      // Nonce tek kullanımlık — aynı mesajla ikinci deneme reddedilmeli
      await assert.rejects(
        () => authenticateWithWallet({ address, signature, message }),
        /Geçersiz|nonce/i
      );
    });
  });

  describe('linkWalletToUser', () => {
    it('should fail for wallet already linked to another user', async () => {
      const user1 = await User.create({
        username: 'user1',
        email: 'user1@example.com',
        password: 'password123',
        walletAddress: '0x1234567890abcdef1234567890abcdef12345678',
      });

      const user2 = await User.create({
        username: 'user2',
        email: 'user2@example.com',
        password: 'password123',
      });

      try {
        // Try to link same wallet to user2
        await linkWalletToUser({
          userId: user2._id,
          address: '0x1234567890abcdef1234567890abcdef12345678',
          signature: '0x' + '2'.repeat(130),
          message: 'Message without an issued nonce',
        });
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.ok(err.message.includes('zaten başka bir hesaba bağlı') || err.message.includes('WALLET_ALREADY_LINKED'));
      }
    });

    it('should fail for invalid signature', async () => {
      const user = await User.create({
        username: 'user3',
        email: 'user3@example.com',
        password: 'password123',
      });

      try {
        await linkWalletToUser({
          userId: user._id,
          address: '0x1234567890abcdef1234567890abcdef12345678',
          signature: '0x' + '2'.repeat(130),
          message: 'Message without an issued nonce',
        });
        assert.fail('Should have thrown error');
      } catch (err) {
        assert.ok(err.message.includes('invalid v') || 
                  err.message.includes('invalid signature') || 
                  err.message.includes('Signature verification failed') ||
                  err.message.includes('İmza doğrulanamadı') ||
                  err.message.includes('Geçersiz'));
      }
    });
  });

  describe('unlinkWallet', () => {
    it('should unlink wallet from user', async () => {
      const user = await User.create({
        username: 'user4',
        email: 'user4@example.com',
        password: 'password123',
        walletAddress: '0x1234567890abcdef1234567890abcdef12345678',
      });

      const updated = await unlinkWallet(user._id);
      
      assert.equal(updated.walletAddress, null);
      assert.equal(updated.walletType, null);
      assert.equal(updated.walletConnectedAt, null);
      assert.equal(updated.walletChainId, null);
    });

    it('should return null wallet fields', async () => {
      const user = await User.create({
        username: 'user5',
        email: 'user5@example.com',
        password: 'password123',
        walletAddress: '0x1234567890abcdef1234567890abcdef12345678',
        walletType: 'metamask',
        walletConnectedAt: new Date(),
        walletChainId: 1,
      });

      const updated = await unlinkWallet(user._id);
      
      assert.equal(updated.walletAddress, null);
      assert.equal(updated.walletType, null);
      assert.equal(updated.walletConnectedAt, null);
      assert.equal(updated.walletChainId, null);
    });
  });

  describe('getUserByWallet', () => {
    it('should return user by wallet address', async () => {
      const address = '0x1234567890abcdef1234567890abcdef12345678';
      const user = await User.create({
        username: 'walletuser',
        email: 'wallet@example.com',
        password: 'password123',
        walletAddress: address.toLowerCase(),
      });

      const found = await getUserByWallet(address);
      assert.ok(found);
      assert.equal(found._id.toString(), user._id.toString());
    });

    it('should return null for non-existent wallet', async () => {
      const found = await getUserByWallet('0x9999999999999999999999999999999999999999');
      assert.equal(found, null);
    });
  });

  describe('isWalletLinked', () => {
    it('should return true for linked wallet', async () => {
      await User.create({
        username: 'linkeduser',
        email: 'linked@example.com',
        password: 'password123',
        walletAddress: '0x1234567890abcdef1234567890abcdef12345678',
      });

      const linked = await isWalletLinked('0x1234567890abcdef1234567890abcdef12345678');
      assert.equal(linked, true);
    });

    it('should return false for unlinked wallet', async () => {
      const linked = await isWalletLinked('0x9999999999999999999999999999999999999999');
      assert.equal(linked, false);
    });
  });
});