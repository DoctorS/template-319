import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSchema, parse, validate } from 'graphql';
import { queryLimits } from '../../src/wallet/query-limits.js';

const schema = buildSchema(
  'type Query { node: Node } type Node { child: Node value: String }',
);

void test('query limits count expanded aliases and repeated fragments', () => {
  const fragment = `fragment F on Node { ${Array.from({ length: 20 }, (_, i) => `f${i}: value`).join(' ')} }`;
  const query = `{ ${Array.from({ length: 11 }, (_, i) => `n${i}: node { ...F }`).join(' ')} } ${fragment}`;
  assert.ok(validate(schema, parse(query), [queryLimits]).length);
  assert.equal(
    validate(schema, parse('{ node { value child { value } } }'), [queryLimits])
      .length,
    0,
  );
});

void test('query limits reject deeply nested selections', () => {
  const query = `{ node { ${'child { '.repeat(9)}value${' }'.repeat(9)} } }`;
  assert.ok(validate(schema, parse(query), [queryLimits]).length);
});
