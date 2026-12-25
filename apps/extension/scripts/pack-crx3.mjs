#!/usr/bin/env node
/**
 * Packs a built Chrome extension .zip into a valid CRX3 (.crx) archive using Node's built-in crypto.
 *
 * Usage:
 *   node scripts/pack-crx3.mjs <input.zip> [output.crx]
 *
 * Signing key resolution:
 *   1. CHROME_EXTENSION_PEM env var (PEM-encoded RSA private key, e.g. GitHub Actions secret)
 *   2. CHROME_EXTENSION_KEY_PATH env var (path to a .pem file)
 *   3. Ephemeral 2048-bit RSA key generated on the fly (valid CRX3, new extension ID each build)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function encodeVarint(value) {
  const bytes = [];
  let n = value >>> 0;
  while (n >= 0x80) {
    bytes.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  bytes.push(n);
  return Buffer.from(bytes);
}

function encodeLengthDelimitedField(fieldNumber, payload) {
  const tag = encodeVarint((fieldNumber << 3) | 2);
  const len = encodeVarint(payload.length);
  return Buffer.concat([tag, len, payload]);
}

function uint32LE(value) {
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(value >>> 0, 0);
  return buf;
}

function loadOrGenerateKeyPair() {
  const pemEnv = process.env.CHROME_EXTENSION_PEM?.trim();
  if (pemEnv) {
    const privateKey = crypto.createPrivateKey(pemEnv);
    const publicKey = crypto.createPublicKey(privateKey);
    return { privateKey, publicKey, ephemeral: false };
  }

  const keyPath = process.env.CHROME_EXTENSION_KEY_PATH?.trim();
  if (keyPath && fs.existsSync(keyPath)) {
    const privateKey = crypto.createPrivateKey(fs.readFileSync(keyPath, 'utf8'));
    const publicKey = crypto.createPublicKey(privateKey);
    return { privateKey, publicKey, ephemeral: false };
  }

  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  return { privateKey, publicKey, ephemeral: true };
}

function crxIdToExtensionId(crxIdBytes) {
  const alphabet = 'abcdefghijklmnop';
  let out = '';
  for (const byte of crxIdBytes) {
    out += alphabet[(byte >> 4) & 0x0f] + alphabet[byte & 0x0f];
  }
  return out;
}

export function createCrx3Buffer(zipBytes, keyPair = loadOrGenerateKeyPair()) {
  const publicKeyDer = keyPair.publicKey.export({ type: 'spki', format: 'der' });
  const crxId = crypto.createHash('sha256').update(publicKeyDer).digest().subarray(0, 16);

  // SignedData { bytes crx_id = 1; }
  const signedHeaderData = encodeLengthDelimitedField(1, crxId);

  // Signature input: "CRX3 SignedData\0" + uint32LE(len) + signedHeaderData + zipBytes
  const signedPrefix = Buffer.from('CRX3 SignedData\0', 'ascii');
  const dataToSign = Buffer.concat([
    signedPrefix,
    uint32LE(signedHeaderData.length),
    signedHeaderData,
    zipBytes,
  ]);
  const signature = crypto.sign('RSA-SHA256', dataToSign, keyPair.privateKey);

  // AsymmetricKeyProof { bytes public_key = 1; bytes signature = 2; }
  const proof = Buffer.concat([
    encodeLengthDelimitedField(1, publicKeyDer),
    encodeLengthDelimitedField(2, signature),
  ]);

  // CrxFileHeader { repeated AsymmetricKeyProof sha256_with_rsa = 2; bytes signed_header_data = 10000; }
  const header = Buffer.concat([
    encodeLengthDelimitedField(2, proof),
    encodeLengthDelimitedField(10000, signedHeaderData),
  ]);

  const crx = Buffer.concat([
    Buffer.from('Cr24', 'ascii'),
    uint32LE(3),
    uint32LE(header.length),
    header,
    zipBytes,
  ]);

  return {
    crx,
    extensionId: crxIdToExtensionId(crxId),
    ephemeral: keyPair.ephemeral,
  };
}

// CLI entry point
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let inputZip = process.argv[2];
  if (!inputZip) {
    const outDir = path.resolve('.output');
    const match = fs.existsSync(outDir)
      ? fs.readdirSync(outDir).find((f) => f.endsWith('-chrome.zip'))
      : null;
    if (!match) {
      console.error('Usage: node scripts/pack-crx3.mjs <input.zip> [output.crx]');
      process.exit(1);
    }
    inputZip = path.join(outDir, match);
  }
  const absInput = path.resolve(inputZip);
  const absOutput = process.argv[3]
    ? path.resolve(process.argv[3])
    : absInput.replace(/\.zip$/i, '.crx');

  const zipBytes = fs.readFileSync(absInput);
  const { crx, extensionId, ephemeral } = createCrx3Buffer(zipBytes);
  fs.writeFileSync(absOutput, crx);
  console.log(
    `Packed CRX3: ${path.basename(absOutput)} (${(crx.length / 1024).toFixed(1)} kB, id=${extensionId}${ephemeral ? ', ephemeral key' : ''})`,
  );
}
