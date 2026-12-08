import { GraphQLScalarType, GraphQLError, Kind } from 'graphql';
import { minorUnits, money } from './money.js';

function parse(value: unknown): string {
  if (typeof value !== 'string') {
    throw new GraphQLError(
      'Money must be a decimal string, for example "10.25"',
      {
        extensions: { code: 'BAD_USER_INPUT' },
      },
    );
  }
  try {
    return money(minorUnits(value));
  } catch (error) {
    throw new GraphQLError(
      error instanceof Error ? error.message : 'Invalid money',
      {
        extensions: { code: 'BAD_USER_INPUT' },
      },
    );
  }
}

export const MoneyScalar = new GraphQLScalarType({
  name: 'Money',
  description:
    'Exact decimal text with two fractional digits; numeric inputs are rejected.',
  serialize(value: unknown): string {
    if (typeof value !== 'string' || !/^-?\d+\.\d{2}$/.test(value)) {
      throw new GraphQLError('Invalid internal money value');
    }
    return value;
  },
  parseValue: parse,
  parseLiteral(node) {
    if (node.kind !== Kind.STRING) return parse(undefined);
    return parse(node.value);
  },
});
