import test from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedOrigin } from '../src/lib/corsPolicy.js';

test('production CORS permits only configured browser origins', () => {
  assert.equal(isAllowedOrigin('https://trusted.example', ['https://trusted.example'], true), true);
  assert.equal(isAllowedOrigin('https://other.example', ['https://trusted.example'], true), false);
  assert.equal(isAllowedOrigin('https://other.example', ['*'], true), false);
  assert.equal(isAllowedOrigin('https://other.example', [], true), false);
  assert.equal(isAllowedOrigin(undefined, [], true), true);
});
test('development wildcard works only when configured or no origins supplied', () => {
  assert.equal(isAllowedOrigin('http://localhost:5173', [], false), true);
  assert.equal(isAllowedOrigin('http://localhost:5173', ['*'], false), true);
  assert.equal(isAllowedOrigin('http://localhost:5173', ['https://trusted.example'], false), false);
});
