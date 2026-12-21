import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Only page operations. Exclude file-bearing commands, arbitrary dispatchers,
// daemon controls and launch flags even when they occur late in a batch.
const operations = new Set(
  'open goto back forward reload snapshot click dblclick hover focus fill type select check uncheck press keydown keyup scroll scrollintoview drag get is find wait eval query read text links form mouse keyboard tab'.split(
    ' ',
  ),
)
const options = new Set(
  '-i -c -d --interactive --compact --depth --selector --full --json --text --url --load --fn --name --exact --first --last --all-texts --fields --no-changes'.split(
    ' ',
  ),
)

function reject() {
  throw Error('Unsupported benchmark batch command')
}

// Accept plain words and whole quoted values. Use JSON for complex quoting.
// Never send the original text back through a second command-line parser.
function parseLine(line) {
  if (/[\r\n\x85\u2028\u2029]/.test(line)) reject()
  line = line.trim()
  if (line.startsWith('[')) return JSON.parse(line)
  const words = []
  const token = /(?:'([^']*)'|"([^"]*)"|([^\s'"\\]+))(?:\s+|$)/gy
  while (token.lastIndex < line.length) {
    const match = token.exec(line)
    if (!match) reject()
    words.push(match[1] ?? match[2] ?? match[3])
  }
  return words
}

export function prepareBatch(cli, argv, stdin) {
  const ardia = cli === 'ardia'
  if (!ardia && cli !== 'agent-browser') reject()
  const flags = ['--json', '--bail', ...(ardia ? ['--parallel', '--no-heal-nav'] : ['--omit-command'])]
  const args = [...argv]
  const batch = []
  if (args[0] === '--json') batch.push(args.shift())
  if (args.shift() !== 'batch') reject()
  batch.push('batch')
  while (flags.includes(args[0])) batch.push(args.shift())
  const rows = args.length
    ? args.map(parseLine)
    : ardia
      ? stdin()
          .split(/\r?\n/)
          .filter((line) => line.trim() && !line.trimStart().startsWith('#'))
          .map(parseLine)
      : JSON.parse(stdin())
  if (!Array.isArray(rows) || !rows.length) reject()
  for (const row of rows) {
    if (!Array.isArray(row) || !operations.has(row[0])) reject()
    for (const word of row) {
      if (
        typeof word !== 'string' ||
        /[\x00-\x1f\x85\u2028\u2029]|file:|^\s*(?:\/|~|[.]+\/)|(?:^|\/)\.\.(?:\/|$)/i.test(word)
      )
        reject()
      if (word.trimStart().startsWith('-') && !options.has(word) && !/^-\d+$/.test(word)) reject()
    }
  }
  // Ardia accepts one JSON argv per argument. Agent Browser needs a JSON
  // matrix on stdin. Neither receives any unvalidated trailing input.
  if (ardia) return { args: [...batch, ...rows.map((row) => JSON.stringify(row))], input: '' }
  return { args: batch, input: JSON.stringify(rows) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , cli, count, command, ...argv] = process.argv
  const pinned = argv.splice(0, Number(count))
  try {
    const { args, input } = prepareBatch(cli, argv, () => readFileSync(0, 'utf8'))
    const result = spawnSync(command, [...pinned, ...args], {
      cwd: process.env.HOME,
      input,
      stdio: ['pipe', 'inherit', 'inherit'],
    })
    process.exitCode = result.status ?? 1
  } catch {
    console.error('Unsupported benchmark batch command')
    process.exitCode = 2
  }
}
