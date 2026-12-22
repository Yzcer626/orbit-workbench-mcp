import test from 'node:test';
import assert from 'node:assert/strict';
import { next } from './counter.mjs';
test('counter increments', () => assert.equal(next(1), 2));
