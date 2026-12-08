import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Kind } from 'graphql';
import { minorUnits, money, positiveAmount } from '../../src/wallet/money.js';
import { MoneyScalar } from '../../src/wallet/money.scalar.js';

void test('money is exact for fractions, negative balances and large amounts', () => {
  assert.equal(money(minorUnits('0.10') + minorUnits('0.20')), '0.30');
  assert.equal(money(minorUnits('-12.34') + minorUnits('0.01')), '-12.33');
  assert.equal(money(minorUnits('9999999999999999.99')), '9999999999999999.99');
  assert.equal(money(-1n), '-0.01');
  assert.equal(positiveAmount('1.2'), '1.20');
});

void test('reject invalid, imprecise and nonpositive mutation amounts', () => {
  for (const value of [
    '1.001',
    'NaN',
    'Infinity',
    '1e3',
    ' 1',
    '01.00',
    '.5',
    '10000000000000000',
  ]) {
    assert.throws(() => minorUnits(value));
  }
  for (const value of ['0', '-0.00', '-1'])
    assert.throws(() => positiveAmount(value));
});

void test('GraphQL money accepts strings and rejects floating point JSON and literals', () => {
  assert.equal(MoneyScalar.parseValue('0.10'), '0.10');
  assert.throws(() => MoneyScalar.parseValue(0.1));
  assert.equal(
    MoneyScalar.parseLiteral({ kind: Kind.STRING, value: '1.2' }, {}),
    '1.20',
  );
  assert.throws(() =>
    MoneyScalar.parseLiteral({ kind: Kind.FLOAT, value: '1.2' }, {}),
  );
});
