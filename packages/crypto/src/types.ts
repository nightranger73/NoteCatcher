export type EncryptedItemType = 'tree' | 'note' | 'asset';

export interface KdfParams {
  algorithm: 'PBKDF2-SHA256';
  iterations: number;
  salt: string; // base64
}

export interface CipherBlob {
  iv: string; // base64 (12 bytes)
  ciphertext: string; // base64
}

export interface VaultHeader {
  version: 1;
  vaultId: string;
  createdAt: string;
  updatedAt: string;
  kdf: KdfParams;
  wrappedDek: CipherBlob;
  verifier: CipherBlob;
}

export interface EncryptedEnvelope {
  v: 1;
  alg: 'AES-256-GCM';
  vaultId: string;
  itemId: string;
  itemType: EncryptedItemType;
  iv: string; // base64
  ciphertext: string; // base64
}

export interface VaultSession {
  readonly vaultId: string;
  readonly dek: CryptoKey;
}

export class InvalidPasswordError extends Error {
  constructor(message = 'Invalid master password or corrupted vault header') {
    super(message);
    this.name = 'InvalidPasswordError';
  }
}

export class DecryptionError extends Error {
  constructor(message = 'Failed to decrypt payload (wrong key, tampered data, or mismatched item ID)') {
    super(message);
    this.name = 'DecryptionError';
  }
}
