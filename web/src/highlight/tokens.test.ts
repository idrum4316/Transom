import { describe, expect, it } from 'vitest'
import { loadLanguage, tokenize } from './grammars'
import { languageOf, type Language } from './languages'
import { packTokens, TOKEN_KINDS, type PackedTokens } from './tokens'

/** Each line's tokens as "kind:text", leaving out plain text. */
function read(text: string, { index, data }: PackedTokens): string[][] {
  return text.split('\n').map((line, i) => {
    const out: string[] = []
    let start = 0
    for (let j = index[i]; j < index[i + 1]; j += 2) {
      if (data[j + 1] !== 0) out.push(`${TOKEN_KINDS[data[j + 1]]}:${line.slice(start, data[j])}`)
      start = data[j]
    }
    return out
  })
}

async function highlighted(language: Language, text: string) {
  await loadLanguage(language)
  const tokens = tokenize(text, language)
  expect(tokens.index).toHaveLength(text.split('\n').length + 1)
  return read(text, tokens)
}

describe('packTokens', () => {
  it('counts an escaped character as one column', () => {
    expect(read(`a<b "x&y" 'c'`, packTokens('a&lt;b <span class="hljs-string">&quot;x&amp;y&quot;</span> &#x27;c&#x27;'))).toEqual([
      ['string:"x&y"'],
    ])
  })

  it('returns to the colour around a nested span', () => {
    const html = '<span class="hljs-string">a<span class="hljs-subst">b</span>c<span class="hljs-unknown">d</span></span>'
    expect(read('abcd', packTokens(html))).toEqual([['string:a', 'string:cd']])
  })

  it('has an entry for every line, empty ones too', () => {
    expect(packTokens('').index).toHaveLength(2)
    expect(packTokens('\n\n').index).toHaveLength(4)
  })
})

describe('tokenize', () => {
  it('carries a comment over line ends', async () => {
    expect(await highlighted('go', '/* one\n\ntwo */ func f() {}')).toEqual([
      ['comment:/* one'],
      [],
      ['comment:two */', 'keyword:func', 'title:f'],
    ])
  })

  it('closes a Python docstring where it ends', async () => {
    expect(await highlighted('python', 'x = """\nreturn\n"""\nreturn 1')).toEqual([
      ['string:"""'],
      ['string:return'],
      ['string:"""'],
      ['keyword:return', 'number:1'],
    ])
  })

  it('highlights JSX', async () => {
    const [line] = await highlighted('typescript', 'const a = <div id="x">hi</div>')
    expect(line).toContain('keyword:const')
    expect(line).toContain('tag:div')
    expect(line).toContain('attr:id')
  })

  // Relies on no other test in this file loading bash.
  it('highlights the shell commands in a Dockerfile', async () => {
    expect(await highlighted('dockerfile', 'FROM alpine\nRUN echo "hi"')).toEqual([
      ['keyword:FROM'],
      ['keyword:RUN', 'type:echo', 'string:"hi"'],
    ])
  })
})

describe('languageOf', () => {
  it.each([
    ['internal/git/diff.go', 'go'],
    ['web/src/App.tsx', 'typescript'],
    ['A.JSON', 'json'],
    ['docker/Dockerfile.dev', 'dockerfile'],
    ['Makefile', 'makefile'],
    ['.env.local', 'properties'],
    ['CMakeLists.txt', 'cmake'],
    ['notes.txt', undefined],
    ['some.go/LICENSE', undefined],
    ['constructor', undefined],
  ])('%s is %s', (path, language) => {
    expect(languageOf(path)).toBe(language)
  })
})
