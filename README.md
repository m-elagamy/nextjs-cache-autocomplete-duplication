# Duplicated `next/cache` autocomplete completions

Minimal reproduction: after `next build` (or `next dev`, or `next typegen`), every `next/cache`
export is offered **twice** in editor autocomplete, with both entries labelled identically as
`Add import from "next/cache"`.

## Reproduce

```bash
pnpm install
pnpm run build
node repro-autocomplete.js
```

Expected output:

```
  export              before build   after build
  ------------------------------------------------
  revalidatePath      1             2   <-- DUPLICATED
  revalidateTag       1             2   <-- DUPLICATED
  ...
FAIL: 10/10 `next/cache` exports gained a duplicate completion after the build.
```

The script exits `1` when duplicates are present.

To see it in an editor instead, open any file after building and type `revalidatePath`.

## What the script does

No IDE required. `repro-autocomplete.js` drives the same TypeScript `LanguageService` API that
`tsserver` — and therefore VS Code IntelliSense — uses, against this project's own `tsconfig.json`
and `node_modules`.

It requests completions on a bare identifier with `includeCompletionsForModuleExports: true`
(the flag the editor sends for auto-import suggestions), resolves each entry to the import it
would insert, and runs the whole thing **twice**: once with `.next/types/cache-life.d.ts` in the
program and once without. That isolates the cause rather than just observing the symptom.

The probe file it completes against lives in memory only and is never written to disk.

## Cause

`.next/types/cache-life.d.ts` has no top-level `import` or `export`, so it is a *script*, not a
module. Its `declare module 'next/cache' { … }` is therefore a standalone **ambient module
declaration** rather than a module augmentation: it shadows `node_modules/next/cache.d.ts` instead
of merging with it, which is why it must re-export every other `next/cache` member.

Ambient declarations win module resolution:

```
before build:  "next/cache" -> node_modules/next/cache.d.ts
after build:   "next/cache" -> .next/types/cache-life.d.ts   (package types shadowed)
```

But TypeScript's auto-import index still indexes `node_modules/next/cache.d.ts` as a module
exporting those names, so both are offered under the specifier `next/cache` — two identical
entries per export.

## Comparing candidate fixes

```bash
node verify-fix-tradeoff.js
```

`verify-fix-tradeoff.js` measures three variants of the generated declaration against the same
project — what Next.js emits today, the module-augmentation approach, and augmentation with the
catch-all `cacheLife(profile: string)` overload removed from the package types — and reports both
the completion count and whether an unknown profile name is still rejected:

```
variant                       revalidateTag  "minutes"   "bogus-profile"
-------------------------------------------------------------------------
ambient (Next.js today)       2 (dup)        accepted    rejected
augmentation                  1              accepted    ACCEPTED
augmentation + no catch-all   1              accepted    rejected
```

The middle row is the trade-off: turning the declaration into an augmentation removes the
duplication but lets the catch-all overload merge back in, so unknown profile names stop being
errors. Variants are supplied as in-memory snapshots; no files are modified.

## Versions

`next` 16.3.4 · `typescript` 5.9.3 · `react` 19.2.8 · Node 24.12.0 · Windows 11

## Resolution

- **Upstream Issue:** [vercel/next.js#98251](https://github.com/vercel/next.js/issues/98251)
- **Merged Fix:** [vercel/next.js#98252](https://github.com/vercel/next.js/pull/98252) (`next/cache`)
