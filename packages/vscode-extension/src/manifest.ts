import { parseTree, findNodeAtLocation, type ParseError } from 'jsonc-parser';
import { PACKAGE_JSON_DEPENDENCY_FIELDS } from '@patch-pulse/shared';

export function dependencies(text: string) {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { allowTrailingComma: true });
  if (!root || errors.length) return [];
  return PACKAGE_JSON_DEPENDENCY_FIELDS.flatMap((section) => {
    const object = findNodeAtLocation(root, [section]);
    if (object?.type !== 'object') return [];
    return (object.children ?? []).flatMap((property) => {
      const [key, value] = property.children ?? [];
      if (!key || value?.type !== 'string') return [];
      const spec = String(value.value);
      if (/^(workspace|link|file|catalog|git|https?):/.test(spec)) return [];
      return [
        {
          name: String(key.value),
          spec,
          start: key.offset,
          offset: value.offset,
          end: value.offset + value.length,
        },
      ];
    });
  });
}
