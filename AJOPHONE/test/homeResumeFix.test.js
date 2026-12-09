import test from 'node:test';
import assert from 'node:assert/strict';

test('container reveal scroll math returns a valid numeric target', async () => {
  const math = await import('../src/utils/scrollMath.js');
  assert.equal(typeof math.getContainerRevealScrollTop, 'function');
  assert.equal(math.getContainerRevealScrollTop(200, -40, 0, 16), 144);
  assert.equal(math.getContainerRevealScrollTop(200, 100, 0, 16), 200);
});

test('resume math prefers current playback, then resume ref, then last position', async () => {
  const { getResumeStartMs } = await import('../src/utils/scrollMath.js');
  assert.equal(getResumeStartMs(12, 400, 90), 12000);
  assert.equal(getResumeStartMs(0, 754, 0), 754000);
  assert.equal(getResumeStartMs(0, null, 12), 12000);
  assert.equal(getResumeStartMs(0, null, 0), 0);
});
