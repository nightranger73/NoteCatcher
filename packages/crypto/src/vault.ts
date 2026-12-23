import {
  DecryptionError,
  InvalidPasswordError,
  type EncryptedEnvelope,
  type EncryptedItemType,
  type VaultHeader,
  type VaultSession,
} from './types.ts';
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  randomBytes,
  toBuffer,
  utf8ToBytes,
} from './encoding.ts';

export const DEFAULT_KDF_ITERATIONS = 600_000;
const MIN_ALLOWED_ITERATIONS = 10_000;
const VERIFIER_PLAINTEXT = 'notecatcher-vault-v1-ok';
const BINARY_MAGIC = new Uint8Array([0x4e, 0x43, 0x30, 0x31]); // "NC01"

function subtle(): SubtleCrypto {
  return globalThis.crypto.subtle;
}

function makeUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function deriveKek(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  if (!password) {
    throw new InvalidPasswordError('Master password cannot be empty');
  }
  if (iterations < MIN_ALLOWED_ITERATIONS) {
    throw new Error(`KDF iterations must be at least ${MIN_ALLOWED_ITERATIONS}`);
  }
  const baseKey = await subtle().importKey(
    'raw',
    utf8ToBytes(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return subtle().deriveKey(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: toBuffer(salt),
      iterations,
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function importDek(rawDek: Uint8Array): Promise<CryptoKey> {
  return subtle().importKey(
    'raw',
    toBuffer(rawDek),
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
}

function buildItemAad(vaultId: string, itemType: EncryptedItemType, itemId: string): Uint8Array<ArrayBuffer> {
  return utf8ToBytes(`notecatcher:v1:${vaultId}:${itemType}:${itemId}`);
}

export async function createVaultHeader(
  password: string,
  options?: { iterations?: number; vaultId?: string },
): Promise<{ header: VaultHeader; session: VaultSession }> {
  const vaultId = options?.vaultId ?? makeUuid();
  const iterations = options?.iterations ?? DEFAULT_KDF_ITERATIONS;
  const salt = randomBytes(32);
  const rawDek = randomBytes(32);

  const kek = await deriveKek(password, salt, iterations);
  const dek = await importDek(rawDek);

  const wrapIv = randomBytes(12);
  const wrappedDekBuf = await subtle().encrypt(
    { name: 'AES-GCM', iv: wrapIv, additionalData: utf8ToBytes(`notecatcher:v1:${vaultId}:dek`) },
    kek,
    rawDek,
  );

  const verifierIv = randomBytes(12);
  const verifierBuf = await subtle().encrypt(
    { name: 'AES-GCM', iv: verifierIv, additionalData: utf8ToBytes(`notecatcher:v1:${vaultId}:verifier`) },
    dek,
    utf8ToBytes(VERIFIER_PLAINTEXT),
  );

  const now = new Date().toISOString();
  const header: VaultHeader = {
    version: 1,
    vaultId,
    createdAt: now,
    updatedAt: now,
    kdf: {
      algorithm: 'PBKDF2-SHA256',
      iterations,
      salt: bytesToBase64(salt),
    },
    wrappedDek: {
      iv: bytesToBase64(wrapIv),
      ciphertext: bytesToBase64(new Uint8Array(wrappedDekBuf)),
    },
    verifier: {
      iv: bytesToBase64(verifierIv),
      ciphertext: bytesToBase64(new Uint8Array(verifierBuf)),
    },
  };

  return { header, session: { vaultId, dek } };
}

export async function unlockVault(
  header: VaultHeader,
  password: string,
): Promise<VaultSession> {
  if (header.version !== 1 || header.kdf.algorithm !== 'PBKDF2-SHA256') {
    throw new InvalidPasswordError('Unsupported vault header format');
  }

  try {
    const salt = base64ToBytes(header.kdf.salt);
    const kek = await deriveKek(password, salt, header.kdf.iterations);

    const rawDekBuf = await subtle().decrypt(
      {
        name: 'AES-GCM',
        iv: base64ToBytes(header.wrappedDek.iv),
        additionalData: utf8ToBytes(`notecatcher:v1:${header.vaultId}:dek`),
      },
      kek,
      base64ToBytes(header.wrappedDek.ciphertext),
    );

    const dek = await importDek(new Uint8Array(rawDekBuf));

    const verifierBuf = await subtle().decrypt(
      {
        name: 'AES-GCM',
        iv: base64ToBytes(header.verifier.iv),
        additionalData: utf8ToBytes(`notecatcher:v1:${header.vaultId}:verifier`),
      },
      dek,
      base64ToBytes(header.verifier.ciphertext),
    );

    if (bytesToUtf8(new Uint8Array(verifierBuf)) !== VERIFIER_PLAINTEXT) {
      throw new InvalidPasswordError();
    }

    return { vaultId: header.vaultId, dek };
  } catch (err) {
    if (err instanceof InvalidPasswordError) throw err;
    throw new InvalidPasswordError();
  }
}

/**
 * Re-wraps the existing DEK with a new password and fresh salt.
 * Existing encrypted notes and assets on Google Drive remain valid without re-uploading.
 */
export async function changeVaultPassword(
  header: VaultHeader,
  currentPassword: string,
  newPassword: string,
  options?: { iterations?: number },
): Promise<{ header: VaultHeader; session: VaultSession }> {
  const session = await unlockVault(header, currentPassword);
  const rawDekBuf = await subtle().exportKey('raw', session.dek);
  const rawDek = new Uint8Array(rawDekBuf);

  const iterations = options?.iterations ?? header.kdf.iterations ?? DEFAULT_KDF_ITERATIONS;
  const newSalt = randomBytes(32);
  const newKek = await deriveKek(newPassword, newSalt, iterations);
  const wrapIv = randomBytes(12);

  const wrappedDekBuf = await subtle().encrypt(
    { name: 'AES-GCM', iv: wrapIv, additionalData: utf8ToBytes(`notecatcher:v1:${header.vaultId}:dek`) },
    newKek,
    toBuffer(rawDek),
  );

  const updatedHeader: VaultHeader = {
    ...header,
    updatedAt: new Date().toISOString(),
    kdf: {
      algorithm: 'PBKDF2-SHA256',
      iterations,
      salt: bytesToBase64(newSalt),
    },
    wrappedDek: {
      iv: bytesToBase64(wrapIv),
      ciphertext: bytesToBase64(new Uint8Array(wrappedDekBuf)),
    },
  };

  return { header: updatedHeader, session };
}

export async function encryptItem(
  session: VaultSession,
  itemId: string,
  itemType: EncryptedItemType,
  plaintext: Uint8Array,
): Promise<EncryptedEnvelope> {
  const iv = randomBytes(12);
  const aad = buildItemAad(session.vaultId, itemType, itemId);

  const ciphertextBuf = await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    session.dek,
    toBuffer(plaintext),
  );

  return {
    v: 1,
    alg: 'AES-256-GCM',
    vaultId: session.vaultId,
    itemId,
    itemType,
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertextBuf)),
  };
}

export async function decryptItem(
  session: VaultSession,
  envelope: EncryptedEnvelope,
  expected?: { itemId?: string; itemType?: EncryptedItemType },
): Promise<Uint8Array> {
  if (envelope.v !== 1 || envelope.alg !== 'AES-256-GCM') {
    throw new DecryptionError('Unsupported encrypted envelope format');
  }
  if (envelope.vaultId !== session.vaultId) {
    throw new DecryptionError('Vault ID mismatch');
  }
  if (expected?.itemId && envelope.itemId !== expected.itemId) {
    throw new DecryptionError('Item ID mismatch');
  }
  if (expected?.itemType && envelope.itemType !== expected.itemType) {
    throw new DecryptionError('Item type mismatch');
  }

  try {
    const aad = buildItemAad(session.vaultId, envelope.itemType, envelope.itemId);
    const plainBuf = await subtle().decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(envelope.iv), additionalData: aad },
      session.dek,
      base64ToBytes(envelope.ciphertext),
    );
    return new Uint8Array(plainBuf);
  } catch {
    throw new DecryptionError();
  }
}

export async function encryptJson<T>(
  session: VaultSession,
  itemId: string,
  itemType: EncryptedItemType,
  data: T,
): Promise<EncryptedEnvelope> {
  return encryptItem(session, itemId, itemType, utf8ToBytes(JSON.stringify(data)));
}

export async function decryptJson<T>(
  session: VaultSession,
  envelope: EncryptedEnvelope,
  expected?: { itemId?: string; itemType?: EncryptedItemType },
): Promise<T> {
  const bytes = await decryptItem(session, envelope, expected);
  return JSON.parse(bytesToUtf8(bytes)) as T;
}

/**
 * Compact binary container format for Google Drive `.enc` files (avoids base64 inflation on images):
 * [0..4]  Magic "NC01"
 * [4..8]  uint32 BE metadata JSON byte length
 * [8..8+L] UTF-8 JSON metadata { v, alg, vaultId, itemId, itemType, iv }
 * [8+L..] Raw AES-256-GCM ciphertext + auth tag bytes
 */
export async function encryptToBinary(
  session: VaultSession,
  itemId: string,
  itemType: EncryptedItemType,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  const iv = randomBytes(12);
  const aad = buildItemAad(session.vaultId, itemType, itemId);
  const ciphertext = new Uint8Array(
    await subtle().encrypt(
      { name: 'AES-GCM', iv, additionalData: aad },
      session.dek,
      toBuffer(plaintext),
    ),
  );

  const metaBytes = utf8ToBytes(
    JSON.stringify({
      v: 1,
      alg: 'AES-256-GCM',
      vaultId: session.vaultId,
      itemId,
      itemType,
      iv: bytesToBase64(iv),
    }),
  );

  const out = new Uint8Array(8 + metaBytes.byteLength + ciphertext.byteLength);
  out.set(BINARY_MAGIC, 0);
  const view = new DataView(out.buffer);
  view.setUint32(4, metaBytes.byteLength, false);
  out.set(metaBytes, 8);
  out.set(ciphertext, 8 + metaBytes.byteLength);
  return out;
}

export async function decryptFromBinary(
  session: VaultSession,
  binary: Uint8Array,
  expected?: { itemId?: string; itemType?: EncryptedItemType },
): Promise<{ itemId: string; itemType: EncryptedItemType; plaintext: Uint8Array }> {
  if (binary.byteLength < 12) {
    throw new DecryptionError('Binary container too short');
  }
  for (let i = 0; i < 4; i++) {
    if (binary[i] !== BINARY_MAGIC[i]) {
      throw new DecryptionError('Invalid binary container magic');
    }
  }

  const view = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);
  const metaLen = view.getUint32(4, false);
  if (8 + metaLen > binary.byteLength) {
    throw new DecryptionError('Corrupted binary container header length');
  }

  const metaJson = bytesToUtf8(binary.subarray(8, 8 + metaLen));
  const meta = JSON.parse(metaJson) as Omit<EncryptedEnvelope, 'ciphertext'>;
  const ciphertext = binary.subarray(8 + metaLen);

  if (meta.v !== 1 || meta.alg !== 'AES-256-GCM') {
    throw new DecryptionError('Unsupported encrypted envelope format');
  }
  if (meta.vaultId !== session.vaultId) {
    throw new DecryptionError('Vault ID mismatch');
  }
  if (expected?.itemId && meta.itemId !== expected.itemId) {
    throw new DecryptionError('Item ID mismatch');
  }
  if (expected?.itemType && meta.itemType !== expected.itemType) {
    throw new DecryptionError('Item type mismatch');
  }

  try {
    const aad = buildItemAad(session.vaultId, meta.itemType, meta.itemId);
    const plainBuf = await subtle().decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(meta.iv), additionalData: aad },
      session.dek,
      toBuffer(ciphertext),
    );
    return {
      itemId: meta.itemId,
      itemType: meta.itemType,
      plaintext: new Uint8Array(plainBuf),
    };
  } catch {
    throw new DecryptionError();
  }
}
