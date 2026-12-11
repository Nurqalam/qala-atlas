// Archive digests are independent integrity assertions, not R2.put options.
// The pinned R2 API accepts exactly one explicit algorithm per put, while a
// stored object can expose automatic MD5 plus that algorithm simultaneously.
import { createHash } from 'node:crypto';

export const R2_CHECKSUM_LENGTHS = Object.freeze({ md5: 32, sha1: 40, sha256: 64, sha384: 96, sha512: 128 });
const preferred = Object.freeze(['sha512', 'sha384', 'sha256', 'sha1', 'md5']);

/** Check every declared native digest against the actual archived/read-back bytes. */
export function validateObjectChecksums(checksums, bytes, label = 'R2 original') {
  if (!checksums || typeof checksums !== 'object' || Array.isArray(checksums)) throw new Error(`${label}: checksum metadata должна быть объектом.`);
  if (!(bytes instanceof Uint8Array)) throw new Error(`${label}: отсутствуют байты оригинала для проверки checksum.`);
  const verified = [];
  for (const [algorithm, expected] of Object.entries(checksums)) {
    if (!Object.hasOwn(R2_CHECKSUM_LENGTHS, algorithm) || typeof expected !== 'string' || expected.length !== R2_CHECKSUM_LENGTHS[algorithm] || !/^[a-f0-9]+$/u.test(expected)) throw new Error(`${label}: недопустимая checksum metadata.`);
    if (createHash(algorithm).update(bytes).digest('hex') !== expected) throw new Error(`${label}.checksums.${algorithm}: контрольная сумма не соответствует байтам оригинала.`);
    verified.push(algorithm);
  }
  return verified;
}

/** Select one verified algorithm; remaining original digests stay in provenance. */
export function oneR2PutChecksum(checksums, bytes, label = 'R2 original') {
  const verified = new Set(validateObjectChecksums(checksums, bytes, label));
  const algorithm = preferred.find(name => verified.has(name));
  return algorithm ? { [algorithm]: Buffer.from(checksums[algorithm], 'hex') } : {};
}
