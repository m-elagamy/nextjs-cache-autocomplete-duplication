# Every `next/cache` export is offered twice in autocomplete after `next build` / `next dev`

## Note on the previous report

This follows up on #77823, which was closed. The closing analysis was **right** about the part I
got wrong: the `.next` size growth is ordinary build cache (`.next/cache`), not duplicated
application code, and no server bundle contains duplicated `next/cache` code. I withdraw that part
entirely.

The closing comment also said:

> With the reported Next.js and TypeScript versions, the TypeScript server exposes only one
> completion for each next/cache export before and after the build.

That is the part I can now show is not the case, and the same comment asked for a new issue with a
minimal reproduction of exactly that:

> If you can reproduce duplicate completions or duplicated runtime code in a project that imports
> next/cache, please open a new issue with that minimal reproduction.

This is that reproduction. It reproduces without importing `next/cache` at all, because the
duplicated entries are auto-import suggestions.

## Link to the code that reproduces this

https://github.com/m-elagamy/nextjs-cache-autocomplete-duplication

```bash
git clone https://github.com/m-elagamy/nextjs-cache-autocomplete-duplication.git
cd nextjs-cache-autocomplete-duplication
pnpm install
pnpm run build
node repro-autocomplete.js
```

`repro-autocomplete.js` needs no IDE. It drives the same TypeScript `LanguageService` API that
`tsserver` — and therefore VS Code IntelliSense — uses, against the project's own `tsconfig.json`
and `node_modules`. It asks for completions on a bare identifier with
`includeCompletionsForModuleExports: true` (what the editor sends), and resolves each entry to the
import it would insert.

## Current vs. Expected behavior

**Expected:** each `next/cache` export is offered once.

**Actual:** after a build, every export is offered twice, and both entries are labelled
identically — `Add import from "next/cache"`. There is no way to tell them apart in the
completion list.

```
  export              before build   after build
  ------------------------------------------------
  revalidatePath      1             2   <-- DUPLICATED
  revalidateTag       1             2   <-- DUPLICATED
  updateTag           1             2   <-- DUPLICATED
  refresh             1             2   <-- DUPLICATED
  unstable_cache      1             2   <-- DUPLICATED
  unstable_noStore    1             2   <-- DUPLICATED
  cacheTag            1             2   <-- DUPLICATED
  cacheLife           2             3   <-- DUPLICATED
  unstable_cacheTag   1             2   <-- DUPLICATED
  unstable_cacheLife  1             2   <-- DUPLICATED

FAIL: 10/10 `next/cache` exports gained a duplicate completion after the build.
```

Two further notes:

- The project does **not** import `next/cache` anywhere. These are auto-import suggestions, so the
  duplication shows up in any file in the project, which is why it is easy to hit and hard to
  ignore.
- `cacheLife` starts at 2 even *before* the build. That is a separate, pre-existing issue: the
  internal path `next/dist/server/use-cache/cache-life` also exports `cacheLife`, so the editor
  offers a deep internal import alongside the public one. Happy to split that out.

## Root cause

`.next/types/cache-life.d.ts` has no top-level `import` or `export`, so it is a *script*, not a
module. That makes its `declare module 'next/cache' { … }` a standalone **ambient module
declaration** rather than a module augmentation — it shadows `node_modules/next/cache.d.ts`
instead of merging with it, which is why it has to re-export every other `next/cache` member.

Ambient declarations win module resolution, so imports resolve to the generated file only:

```
before build:  "next/cache" -> node_modules/next/cache.d.ts
after build:   "next/cache" -> .next/types/cache-life.d.ts     (package types shadowed)
```

But TypeScript's auto-import index still indexes `node_modules/next/cache.d.ts` as a module
exporting those names. Both modules are therefore offered under the specifier `next/cache`,
producing two identical entries per export.

The file is written by `next build`, `next dev` **and** `next typegen`, so this is not
build-specific:

- `next/dist/build/index.js` (`distDir/types/cache-life.d.ts`)
- `next/dist/server/lib/router-utils/setup-dev-bundler.js`
- `next/dist/cli/next-typegen.js`

Note that simply making the generated file a module augmentation is not sufficient on its own —
the catch-all `export function cacheLife(profile: string): void` in `next/cache.d.ts` then merges
back in and profile-name validation is silently lost. I have measured a couple of directions that
keep the narrowing while removing the duplication, and I am happy to write them up or open a PR if
that would be useful — I did not want to presume the right trade-off here, since it touches the
public `next/cache` types.

## Provide environment information

```
Operating System:
  Platform: win32
  Arch: x64
  Version: Windows 11 Pro
  Available memory (MB): 32603
  Available CPU cores: 12
Binaries:
  Node: 24.12.0
  npm: 11.6.2
  Yarn: N/A
  pnpm: 11.1.3
Relevant Packages:
  next: 16.3.4 // Latest available version is detected (16.3.4).
  eslint-config-next: N/A
  react: 19.2.8
  react-dom: 19.2.8
  typescript: 5.9.3
Next.js Config:
  output: N/A
```

## Which area(s) are affected?

TypeScript (types), Developer Experience

## Which stage(s) are affected?

`next build` (local), `next dev` (local)
