import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { R2_CHECKSUM_LENGTHS, oneR2PutChecksum, validateObjectChecksums } from '../scripts/local-archive-checksums.mjs';

const algorithms = Object.keys(R2_CHECKSUM_LENGTHS) as Array<keyof typeof R2_CHECKSUM_LENGTHS>;
const contents = [Buffer.alloc(0), Buffer.from([0, 255, 1, 128, 10, 34, 92])];
const digest = (algorithm: string, bytes: Uint8Array) => createHash(algorithm).update(bytes).digest('hex');
for (const algorithm of algorithms) for (const bytes of contents) {
  test(`R2 archive verifies ${algorithm} for ${bytes.length === 0 ? 'empty' : 'binary'} original and passes one put option`, () => {
    const checksums = Object.fromEntries(['md5', algorithm].map(name => [name, digest(name, bytes)]));
    assert.deepEqual(validateObjectChecksums(checksums, bytes).sort(), Object.keys(checksums).sort());
    const chosen = oneR2PutChecksum(checksums, bytes);
    assert.equal(Object.keys(chosen).length, 1);
    const [name, value] = Object.entries(chosen)[0];
    assert.equal(name, algorithm);
    assert.equal(value.toString('hex'), digest(algorithm, bytes));
  });
}

test('all 31 nonempty combinations verify every digest and select one strongest supported option without mutation', () => {
  for (const bytes of contents) for (let mask = 1; mask < 1 << algorithms.length; mask++) {
    const names = algorithms.filter((_, index) => mask & (1 << index));
    const checksums = Object.fromEntries(names.map(name => [name, digest(name, bytes)]));
    const before = JSON.stringify(checksums), selected = oneR2PutChecksum(checksums, bytes);
    assert.equal(Object.keys(selected).length, 1);
    const expected = (['sha512', 'sha384', 'sha256', 'sha1', 'md5'] as const).find(name => names.includes(name));
    assert.equal(Object.keys(selected)[0], expected);
    assert.equal(JSON.stringify(checksums), before);
    assert.equal(validateObjectChecksums(checksums, bytes).length, names.length);
  }
});

test('a false digest is rejected for every supported algorithm and empty/nonempty original before selecting put options', () => {
  for (const bytes of contents) for (const algorithm of algorithms) {
    const checksums = Object.fromEntries(algorithms.map(name => [name, digest(name, bytes)]));
    checksums[algorithm] = '0'.repeat(R2_CHECKSUM_LENGTHS[algorithm]);
    for (const execute of [validateObjectChecksums, oneR2PutChecksum]) assert.throws(() => execute(checksums, bytes, 'objects/synthetic.bin'), error => error instanceof Error && error.message.includes('.checksums.' + algorithm) && !error.message.includes(checksums[algorithm]));
  }
});

test('malformed or unknown checksum declarations are refused without logging their values', () => {
  for (const checksums of [null, [], { unknown: 'PRIVATE' }, { sha256: 'PRIVATE' }, { sha256: 'A'.repeat(64) }, { md5: 1 }]) assert.throws(() => validateObjectChecksums(checksums, contents[0]), error => error instanceof Error && !error.message.includes('PRIVATE'));
});

test('an object with no native digest still has no artificial put precondition', () => {
  assert.deepEqual(validateObjectChecksums({}, contents[0]), []);
  assert.deepEqual(oneR2PutChecksum({}, contents[0]), {});
});
