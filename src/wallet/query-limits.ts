import { GraphQLError, Kind } from 'graphql';
import type { ValidationRule } from 'graphql';

/** Bound the expanded document, including repeated named fragments and aliases. */
export const queryLimits: ValidationRule = (context) => {
  const document = context.getDocument();
  const fragments = new Map(
    document.definitions
      .filter((d) => d.kind === Kind.FRAGMENT_DEFINITION)
      .map((d) => [d.name.value, d]),
  );
  let fields = 0;
  function walk(
    selections: readonly import('graphql').SelectionNode[],
    depth: number,
    visited: Set<string>,
  ): void {
    if (depth > 8 || fields > 200)
      throw new GraphQLError(
        'Query exceeds depth (8) or expanded field (200) limit',
      );
    for (const selection of selections) {
      if (selection.kind === Kind.FIELD) {
        fields++;
        if (fields > 200)
          throw new GraphQLError('Query exceeds expanded field (200) limit');
        if (selection.selectionSet)
          walk(selection.selectionSet.selections, depth + 1, visited);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        walk(selection.selectionSet.selections, depth, visited);
      } else if (!visited.has(selection.name.value)) {
        const fragment = fragments.get(selection.name.value);
        if (fragment)
          walk(
            fragment.selectionSet.selections,
            depth,
            new Set([...visited, selection.name.value]),
          );
      }
    }
  }
  return {
    Document() {
      try {
        for (const definition of document.definitions) {
          if (definition.kind === Kind.OPERATION_DEFINITION)
            walk(definition.selectionSet.selections, 0, new Set());
        }
      } catch (error) {
        if (error instanceof GraphQLError) context.reportError(error);
        else throw error;
      }
    },
  };
};
