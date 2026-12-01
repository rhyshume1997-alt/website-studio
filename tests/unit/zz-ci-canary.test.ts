// TEMPORARY (P2-0): proves a failing test makes the GitHub check fail. Removed in the next commit.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('deliberate failure to prove CI reports it (P2-0 demonstration)', () => {
  assert.fail('Deliberate failure: this test exists only to show that CI catches failures.');
});
