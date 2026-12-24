// Where an in-house game entry leads (pure part; the hook is games/useGameHref.js).
//
// CORE's catalogues, favourites and recently-played records name an in-house game by its
// `/games/<slug>` path; that path stays the game's identity. The link target is resolved per tenant:
// an installed module (extensions/registry.js `gameRoute`) may send the entry to its own play route,
// e.g. a non-custodial tenant's. Every other path is returned unchanged.

const INHOUSE_PATH = /^\/games\/([a-z0-9][a-z0-9-]*)$/;

/** '/games/crash' -> 'crash'; anything else -> null. */
export function inhouseSlugFromPath(path) {
  const match = typeof path === 'string' ? INHOUSE_PATH.exec(path) : null;
  return match ? match[1] : null;
}

/** The link target of `path` for this mode; non in-house paths are returned as they are. */
export function resolveGameHref(registry, path, mode) {
  const slug = inhouseSlugFromPath(path);
  return slug ? registry.gamePath(slug, mode) : path;
}
