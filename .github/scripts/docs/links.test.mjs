import assert from 'node:assert/strict'
import test from 'node:test'
import { inspect } from './links.mjs'

function check(source) {
  const files = {
    'README.md': '# Start\n## Mine *one* line!\n## Mine one line\n<a id="custom"></a>',
    'docs/help.md': source,
    'img/Two words.png': '',
  }
  return inspect(new Set(Object.keys(files)), (file) => files[file])
}

test('nested, reference and HTML links resolve across directories and duplicate headings', () => {
  const result = check(
    [
      '# Local guide',
      '[local](#local-guide) [second](../README.md#mine-one-line-1)',
      '[![example](../img/Two%20words.png)](../README.md#custom)',
      '[first][ref]',
      '',
      '[ref]: ../README.md#mine-one-line',
      '',
      '<img src="../img/Two%20words.png">',
    ].join('\n'),
  )
  assert.deepEqual(result.errors, [])
  assert.equal(result.checked, 6)
})

test('reports broken images, paths, case and fragments with their source', () => {
  const result = check(
    '![x](gone.png) [file](../readme.md) [bad](#missing) [doc](../README.md#lost)',
  )
  assert.equal(result.errors.length, 4)
  for (const error of result.errors) assert.match(error, /^docs\/help\.md → /)
})

test('ignores examples in code and collects web links without fetching them', () => {
  const result = check(
    [
      '`[bad](missing)`',
      '```md',
      '[bad](missing)',
      '```',
      '[site](https://example.org/#one) [site](https://example.org/#two)',
    ].join('\n'),
  )
  assert.deepEqual(result.errors, [])
  assert.deepEqual([...result.external.keys()], ['https://example.org/'])
})
