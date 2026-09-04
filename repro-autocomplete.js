/**
 * Reproduces duplicated `next/cache` auto-import completions caused by the
 * generated `.next/types/cache-life.d.ts`.
 *
 *   node repro-autocomplete.js
 *
 * No IDE required. This drives the same TypeScript LanguageService API that
 * `tsserver` (and therefore VS Code IntelliSense) uses, against this project's
 * real tsconfig.json and real node_modules.
 *
 * Expected: every `next/cache` export is offered exactly once.
 * Actual:   every export is offered twice once `.next/types/cache-life.d.ts`
 *           exists, both entries labelled `Add import from "next/cache"`.
 *
 * Exits 1 if duplicates are detected.
 */
const path = require('path')
const fs = require('fs')

const PROJECT = __dirname
const NL = '\n'

const tsPath = path.join(PROJECT, 'node_modules/typescript/lib/typescript.js')
if (!fs.existsSync(tsPath)) {
  console.error('typescript not found - run `pnpm install` first.')
  process.exit(1)
}
const ts = require(tsPath)

const norm = (p) => p.split(path.sep).join('/')
const CACHE_LIFE = norm(path.join(PROJECT, '.next/types/cache-life.d.ts'))
// Virtual file - never written to disk.
const PROBE = norm(path.join(PROJECT, 'app/__autocomplete_probe.tsx'))

const EXPORTS = [
  'revalidatePath',
  'revalidateTag',
  'updateTag',
  'refresh',
  'unstable_cache',
  'unstable_noStore',
  'cacheTag',
  'cacheLife',
  'unstable_cacheTag',
  'unstable_cacheLife',
]

// What VS Code sends for auto-import suggestions.
const PREFERENCES = {
  includeCompletionsForModuleExports: true,
  includeCompletionsWithInsertText: true,
  includeInsertTextCompletions: true,
}
const FORMAT = ts.getDefaultFormatCodeSettings(NL)

function createService(includeCacheLife, getProbeText) {
  const configPath = path.join(PROJECT, 'tsconfig.json')
  const config = ts.readConfigFile(configPath, ts.sys.readFile).config
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, PROJECT)

  let fileNames = parsed.fileNames.map(norm).filter((f) => f !== PROBE)
  if (!includeCacheLife) fileNames = fileNames.filter((f) => f !== CACHE_LIFE)
  fileNames.push(PROBE)

  let version = 0
  const host = {
    getScriptFileNames: () => fileNames,
    getScriptVersion: (f) => (norm(f) === PROBE ? String(version) : '1'),
    getScriptSnapshot: (f) => {
      if (norm(f) === PROBE) return ts.ScriptSnapshot.fromString(getProbeText())
      if (!fs.existsSync(f)) return undefined
      return ts.ScriptSnapshot.fromString(fs.readFileSync(f, 'utf8'))
    },
    getCurrentDirectory: () => PROJECT,
    getCompilationSettings: () => parsed.options,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: (f) => (norm(f) === PROBE ? true : ts.sys.fileExists(f)),
    readFile: (f) => (norm(f) === PROBE ? getProbeText() : ts.sys.readFile(f)),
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

/** Completions offered for `name` typed as a bare identifier, with their import source. */
function completionsFor(includeCacheLife) {
  let probeText = ''
  const { service, bumpVersion } = createService(includeCacheLife, () => probeText)
  const result = {}

  for (const name of EXPORTS) {
    probeText = `export default function Probe() {${NL}  ${name}${NL}  return null${NL}}${NL}`
    bumpVersion()
    const position = probeText.indexOf(name, 30) + name.length

    const completions = service.getCompletionsAtPosition(PROBE, position, PREFERENCES)
    const entries = (completions?.entries ?? []).filter((e) => e.name === name)

    result[name] = entries.map((entry) => {
      const details = service.getCompletionEntryDetails(
        PROBE,
        position,
        entry.name,
        FORMAT,
        entry.source,
        PREFERENCES,
        entry.data
      )
      return details?.codeActions?.[0]?.description ?? '(already in scope)'
    })
  }
  return result
}

const builtArtifactExists = fs.existsSync(CACHE_LIFE)
const nextVersion = require(path.join(PROJECT, 'node_modules/next/package.json')).version

console.log(`next ${nextVersion} / typescript ${ts.version} / node ${process.version}`)
console.log(`.next/types/cache-life.d.ts present: ${builtArtifactExists}`)
if (!builtArtifactExists) {
  console.error(NL + 'Run `pnpm run build` (or `npx next typegen`) first, then re-run this script.')
  process.exit(1)
}

const before = completionsFor(false)
const after = completionsFor(true)

console.log(NL + 'Auto-import completions offered for each `next/cache` export:' + NL)
console.log('  export              before build   after build')
console.log('  ' + '-'.repeat(48))

let duplicated = 0
for (const name of EXPORTS) {
  const b = before[name].length
  const a = after[name].length
  if (a > b) duplicated++
  console.log(
    '  ' +
      name.padEnd(20) +
      String(b).padEnd(14) +
      String(a) +
      (a > b ? '   <-- DUPLICATED' : '')
  )
}

console.log(NL + 'Import sources after the build:' + NL)
for (const name of EXPORTS) {
  console.log('  ' + name)
  for (const action of after[name]) console.log('      ' + action)
}

if (duplicated > 0) {
  console.log(
    NL +
      `FAIL: ${duplicated}/${EXPORTS.length} \`next/cache\` exports gained a duplicate ` +
      `completion after the build.`
  )
  process.exit(1)
}

console.log(NL + 'PASS: no duplicated completions.')
