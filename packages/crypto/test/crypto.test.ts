import { describe, expect, it } from 'vitest';
import {
  DecryptionError,
  InvalidPasswordError,
  changeVaultPassword,
  createVaultHeader,
  decryptFromBinary,
  decryptItem,
  decryptJson,
  encryptItem,
  encryptJson,
  encryptToBinary,
  unlockVault,
} from '../src/index.ts';

const TEST_ITERATIONS = 10_000;

describe('@notecatcher/crypto', () => {
  it('creates a vault, unlocks with correct password, and rejects wrong password', async () => {
    const { header, session } = await createVaultHeader('super-secret-pass', {
      iterations: TEST_ITERATIONS,
    });

    expect(header.version).toBe(1);
    expect(header.kdf.algorithm).toBe('PBKDF2-SHA256');

    const unlocked = await unlockVault(header, 'super-secret-pass');
    expect(unlocked.vaultId).toBe(session.vaultId);

    await expect(unlockVault(header, 'wrong-password')).rejects.toBeInstanceOf(
      InvalidPasswordError,
    );
  });

  it('encrypts/decrypts JSON notes and binary images with AAD anti-swap protection', async () => {
    const { session } = await createVaultHeader('pass-123', { iterations: TEST_ITERATIONS });

    const notePayload = { title: 'Segreto', body: '# Contenuto privato' };
    const env = await encryptJson(session, 'note-42', 'note', notePayload);
    expect(env.ciphertext).not.toContain('Segreto');

    const decoded = await decryptJson<typeof notePayload>(session, env, {
      itemId: 'note-42',
      itemType: 'note',
    });
    expect(decoded).toEqual(notePayload);

    // Reject itemId mismatch / swap attack
    await expect(
      decryptItem(session, { ...env, itemId: 'note-99' }),
    ).rejects.toBeInstanceOf(DecryptionError);

    // Binary container round-trip for images
    const fakePng = new Uint8Array(64 * 1024);
    for (let i = 0; i < fakePng.length; i++) fakePng[i] = i % 251;

    const binEnc = await encryptToBinary(session, 'img-01', 'asset', fakePng);
    const binDec = await decryptFromBinary(session, binEnc, {
      itemId: 'img-01',
      itemType: 'asset',
    });
    expect(binDec.plaintext).toEqual(fakePng);

    // Tamper 1 bit in ciphertext
    const tampered = new Uint8Array(binEnc);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0x01;
    await expect(decryptFromBinary(session, tampered)).rejects.toBeInstanceOf(DecryptionError);
  });

  it('changes master password without re-encrypting existing notes', async () => {
    const { header, session } = await createVaultHeader('old-password', {
      iterations: TEST_ITERATIONS,
    });
    const encryptedNote = await encryptJson(session, 'n-1', 'note', { text: 'hello' });

    const rotated = await changeVaultPassword(header, 'old-password', 'new-password', {
      iterations: TEST_ITERATIONS,
    });

    await expect(unlockVault(rotated.header, 'old-password')).rejects.toBeInstanceOf(
      InvalidPasswordError,
    );

    const newSession = await unlockVault(rotated.header, 'new-password');
    const decrypted = await decryptJson<{ text: string }>(newSession, encryptedNote, {
      itemId: 'n-1',
      itemType: 'note',
    });
    expect(decrypted.text).toBe('hello');
  });
});
