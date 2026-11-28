import { CORE_SCHEMA, defineMappingTag, intCoreTag, mapTag } from "js-yaml";

// v4's JSON_SCHEMA used Core scalar resolution and also recognized binary
// and signed radix-prefixed integers. Keep those unquoted values non-string
// so they cannot accidentally become workspace patterns after the upgrade.
export const V4_SCALAR_SCHEMA = CORE_SCHEMA.withTags({
  ...intCoreTag,
  resolve: (source, isExplicit, tag) =>
    intCoreTag.resolve(source, isExplicit || /^[-+]?0[bxo]/.test(source), tag),
});

// Preserve v4's mapping shape for !!set instead of returning a JS Set.
function legacySetTag(accepts: (value: unknown) => boolean) {
  return defineMappingTag("tag:yaml.org,2002:set", {
    ...mapTag,
    identify: () => false,
    addPair: (container, key, value) =>
      accepts(value) ? mapTag.addPair(container, key, value) : "cannot resolve a set item",
  });
}

export const v4SetTag = legacySetTag((value) => value === null);

// Compose's string-preserving schema accepts spelled nulls inside this tag
// without turning on implicit null resolution elsewhere.
export const composeSetTag = legacySetTag(
  (value) => value === null || (typeof value === "string" && /^(?:~|null)?$/i.test(value))
);
