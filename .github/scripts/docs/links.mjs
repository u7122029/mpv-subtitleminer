import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { posix as path } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import GithubSlugger from 'github-slugger'
import { marked } from 'marked'
import { parseFragment } from 'parse5'

const markdown = /\.(?:md|markdown)$/i

// Parse rendered Markdown so references, tables, HTML and nested image links
// behave like links, while examples inside code blocks stay literal.
function parse(source) {
  const anchors = new Set()
  const links = []
  const slugger = new GithubSlugger()
  function visit(node) {
    const attrs = Object.fromEntries((node.attrs ?? []).map(({ name, value }) => [name, value]))
    if (attrs.id) anchors.add(attrs.id)
    if (node.tagName === 'a' && attrs.name) anchors.add(attrs.name)
    if (node.tagName === 'a' && attrs.href !== undefined) links.push(attrs.href)
    if (node.tagName === 'img' && attrs.src !== undefined) links.push(attrs.src)
    const text = node.value ?? (node.childNodes ?? []).map(visit).join('')
    if (/^h[1-6]$/.test(node.tagName)) anchors.add(slugger.slug(text.trim()))
    return text
  }
  visit(parseFragment(marked.parse(source)))
  return { anchors, links }
}

export function inspect(files, read) {
  const documents = new Map()
  const external = new Map()
  const errors = []
  let checked = 0
  for (const file of files) {
    if (markdown.test(file)) documents.set(file, parse(read(file)))
  }
  const directories = new Set()
  for (const file of files) {
    for (let dir = path.dirname(file); dir !== '.'; dir = path.dirname(dir)) directories.add(dir)
  }
  for (const [file, { links }] of documents) {
    for (const link of links) {
      try {
        if (/^(?:https?:)?\/\//i.test(link)) {
          const url = new URL(link.startsWith('//') ? 'https:' + link : link)
          url.hash = ''
          if (!external.has(url.href)) external.set(url.href, new Set())
          external.get(url.href).add(file)
          continue
        }
        if (/^(mailto|tel):/i.test(link)) continue
        if (!link || /^[a-z][\w+.-]*:/i.test(link)) throw Error('empty or unsupported destination')
        const [raw, fragment] = link.split(/#(.*)/s)
        const target = decodeURIComponent(raw.split('?')[0])
        const dest = !target
          ? file
          : path.join(target.startsWith('/') ? '.' : path.dirname(file), target)
        const name = dest.replace(/\/$/, '')
        if (!files.has(name) && !directories.has(name) && name !== '.') throw Error('missing path')
        const doc = documents.get(name)
        if (doc && fragment && !doc.anchors.has(decodeURIComponent(fragment))) {
          throw Error('missing heading or HTML anchor')
        }
        checked++
      } catch (err) {
        errors.push(`${file} → ${link} (${err.message})`)
      }
    }
  }
  return { checked, external, errors }
}

async function checkWeb(url) {
  // Use GET because some sites reject HEAD. Only the response status is needed.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15000) })
      await response.body?.cancel()
      if (response.ok) return
      if (response.status < 500 && response.status !== 429) return 'HTTP ' + response.status
      throw Error('HTTP ' + response.status)
    } catch (err) {
      if (attempt === 2) return err.message
      await delay(1500 * (attempt + 1))
    }
  }
}

if (import.meta.main) {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  process.chdir(root)
  // Git paths keep case-sensitive checks consistent on Windows and Linux.
  const paths = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
  const files = new Set(paths.split('\0').filter((file) => file && existsSync(file)))
  const { checked, external, errors } = inspect(files, (file) => readFileSync(file, 'utf8'))
  console.log(`Checked ${checked} local references. Found ${external.size} web destinations.`)
  if (process.argv.includes('--external')) {
    for (const [url, sources] of external) {
      const failure = await checkWeb(url)
      if (failure) errors.push(`${[...sources].join(', ')} → ${url} (${failure})`)
    }
  }
  for (const error of errors) console.error(error)
  if (errors.length) process.exitCode = 1
}
