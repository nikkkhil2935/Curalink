import test from 'node:test';
import assert from 'node:assert/strict';
import { workspaceAccessStatus } from '../src/lib/workspaceAccess.js';
const key = 'x'.repeat(32);
test('production workspace API fails closed without operator credential', () => {
  assert.equal(workspaceAccessStatus(undefined, undefined, true), 503);
  assert.equal(workspaceAccessStatus(undefined, 'short', true), 503);
  assert.equal(workspaceAccessStatus(undefined, key, true), 401);
  assert.equal(workspaceAccessStatus('Bearer ' + 'y'.repeat(32), key, true), 401);
  assert.equal(workspaceAccessStatus('Bearer ' + key, key, true), 200);
  assert.equal(workspaceAccessStatus(undefined, undefined, false), 200);
  assert.equal(workspaceAccessStatus(undefined, key, false), 401);
});
