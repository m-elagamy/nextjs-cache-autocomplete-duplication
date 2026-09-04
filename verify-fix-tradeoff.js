/**
 * Measures the trade-off between candidate fixes for the duplicated `next/cache`
 * completions (vercel/next.js#98251).
 *
 *   pnpm run build && node verify-fix-tradeoff.js
 *
 * Three variants of `.next/types/cache-life.d.ts` are measured against the same
 * project. Nothing is written to disk - each variant is supplied to the
 * TypeScript LanguageService as an in-memory snapshot.
 *
 *   1. ambient       - what Next.js generates today: a script containing
 *                      `declare module 'next/cache'`, which SHADOWS the package
 *                      types and therefore re-exports every other member.
 *
 *   2. augmentation  - the approach in vercel/next.js#98252: prepend `export {}`
 *                      so the declaration MERGES instead, keeping only the
 *                      cacheLife profile overloads. `packages/next/cache.d.ts`
 *                      is left untouched.
 *
 *   3. augmentation  - variant 2, plus removing the catch-all
 *      + no catch-all   `export function cacheLife(profile: string): void`
 *                       overload from the package types.
 *
 * Two properties are measured for each:
 *
 *   - duplicates: how many autocomplete entries `revalidateTag` produces.
 *   - narrowing:  whether `cacheLife('bogus-profile')` is rejected.
 */
const path = require('path')
const fs = require('fs')

const PROJECT = __dirname
const NL = '\n'

const ts = require(path.join(PROJECT, 'node_modules/typescript/lib/typescript.js'))

const norm = (p) => p.split(path.sep).join('/')
const GENERATED = norm(path.join(PROJECT, '.next/types/cache-life.d.ts'))
const PROBE = norm(path.join(PROJECT, 'app/__tradeoff_probe.tsx'))

if (!fs.existsSync(GENERATED)) {
  console.error('Run `pnpm run build` (or `npx next typegen`) first.')
  process.exit(1)
}

const PACKAGE_TYPES = norm(fs.realpathSync(path.join(PROJECT, 'node_modules/next/cache.d.ts')))

const generatedToday = fs.readFileSync(GENERATED, 'utf8')
const packageToday = fs.readFileSync(PACKAGE_TYPES, 'utf8')

// The cacheLife profile overloads, lifted out of the generated declaration.
const moduleBody = generatedToday.slice(
  generatedToday.indexOf('{') + 1,
  generatedToday.lastIndexOf('}')
)
const profileOverloads = moduleBody.slice(
  moduleBody.indexOf('/**'),
  moduleBody.lastIndexOf('): void') + '): void'.length
)

const generatedAsAugmentation =
  'export {}' + NL + "declare module 'next/cache' {" + NL + profileOverloads + NL + '}' + NL

const packageWithoutCatchAll = packageToday
  .split(NL)
  .filter((line) => !/^export function cacheLife\(profile: string\): void\s*$/.test(line))
  .join(NL)

const VARIANTS = [
  {
    label: 'ambient (Next.js today)',
    generated: generatedToday,
    packageTypes: packageToday,
  },
  {
    label: 'augmentation (PR #98252)',
    generated: generatedAsAugmentation,
    packageTypes: packageToday,
  },
  {
    label: 'augmentation + no catch-all',
    generated: generatedAsAugmentation,
    packageTypes: packageWithoutCatchAll,
  },
]

const PREFERENCES = {
  includeCompletionsForModuleExports: true,
  includeCompletionsWithInsertText: true,
  includeInsertTextCompletions: true,
}

function createService(variant, getProbeText) {
  const config = ts.readConfigFile(path.join(PROJECT, 'tsconfig.json'), ts.sys.readFile).config
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, PROJECT)

  const fileNames = parsed.fileNames.map(norm).filter((f) => f !== PROBE)
  fileNames.push(PROBE)

  const override = (f) => {
    const n = norm(f)
    if (n === PROBE) return getProbeText()
    if (n === GENERATED) return variant.generated
    if (n === PACKAGE_TYPES) return variant.packageTypes
    return undefined
  }

  let version = 0
  const host = {
    getScriptFileNames: () => fileNames,
    getScriptVersion: (f) => (norm(f) === PROBE ? String(version) : '1'),
    getScriptSnapshot: (f) => {
      const text = override(f)
      if (text !== undefined) return ts.ScriptSnapshot.fromString(text)
      if (!fs.existsSync(f)) return undefined
      return ts.ScriptSnapshot.fromString(fs.readFileSync(f, 'utf8'))
    },
    getCurrentDirectory: () => PROJECT,
    getCompilationSettings: () => parsed.options,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: (f) => (norm(f) === PROBE ? true : ts.sys.fileExists(f)),
    readFile: (f) => {
      const text = override(f)
      return text !== undefined ? text : ts.sys.readFile(f)
    },
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
    realpath: ts.sys.realpath,
  }

  return {
    service: ts.createLanguageService(host, ts.createDocumentRegistry()),
    bumpVersion: () => version++,
  }
}

function measure(variant) {
  let probeText = ''
  const { service, bumpVersion } = createService(variant, () => probeText)

  // How many completions does `revalidateTag` produce?
  probeText = `export default function P() {${NL}  revalidateTag${NL}  return null${NL}}${NL}`
  bumpVersion()
  const position = probeText.indexOf('revalidateTag', 30) + 'revalidateTag'.length
  const completions = service.getCompletionsAtPosition(PROBE, position, PREFERENCES)
  const duplicates = (completions?.entries ?? []).filter((e) => e.name === 'revalidateTag').length

  // Is a configured profile still accepted?
  probeText =
    "import { cacheLife } from 'next/cache'" + NL +
    'export async function f() { cacheLife("minutes") }' + NL
  bumpVersion()
  const validAccepted = service.getSemanticDiagnostics(PROBE).length === 0

  // Is an unknown profile still rejected?
  probeText =
    "import { cacheLife } from 'next/cache'" + NL +
    'export async function f() { cacheLife("bogus-profile") }' + NL
  bumpVersion()
  const bogusRejected = service.getSemanticDiagnostics(PROBE).length > 0

  return { duplicates, validAccepted, bogusRejected }
}

const nextVersion = require(path.join(PROJECT, 'node_modules/next/package.json')).version
console.log(`next ${nextVersion} / typescript ${ts.version}` + NL)

const pad = (s, n) => String(s).padEnd(n)
console.log(
  pad('variant', 30) + pad('revalidateTag', 15) + pad('"minutes"', 12) + pad('"bogus-profile"', 16)
)
console.log('-'.repeat(73))

const rows = []
for (const variant of VARIANTS) {
  const r = measure(variant)
  rows.push({ variant, ...r })
  console.log(
    pad(variant.label, 30) +
      pad(r.duplicates > 1 ? `${r.duplicates} (dup)` : r.duplicates, 15) +
      pad(r.validAccepted ? 'accepted' : 'ERROR', 12) +
      pad(r.bogusRejected ? 'rejected' : 'ACCEPTED', 16)
  )
}

console.log(
  NL +
    'Reading the table: the first row is the bug. The second removes the duplicate' + NL +
    'but also stops rejecting unknown profile names, because the catch-all' + NL +
    '`cacheLife(profile: string)` overload in next/cache.d.ts merges back in once the' + NL +
    'generated declaration augments instead of shadowing. The third keeps both.'
)
