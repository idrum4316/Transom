/**
 * The colours a token can have. A token is stored as an index into this list;
 * index 0 is plain text. Each has a .syn-<name> class in styles.css.
 */
export const TOKEN_KINDS = [
  'plain',
  'comment',
  'keyword',
  'string',
  'number',
  'title',
  'type',
  'attr',
  'tag',
  'meta',
] as const

type TokenKind = (typeof TOKEN_KINDS)[number]

/** highlight.js scopes, by the colour they take. A scope not listed keeps the colour around it. */
const scopes: Partial<Record<string, TokenKind>> = {
  addition: 'string',
  attr: 'attr',
  attribute: 'attr',
  built_in: 'type',
  bullet: 'keyword',
  char: 'number',
  code: 'string',
  comment: 'comment',
  deletion: 'keyword',
  doctag: 'keyword',
  keyword: 'keyword',
  link: 'string',
  literal: 'number',
  meta: 'meta',
  name: 'tag',
  number: 'number',
  property: 'attr',
  quote: 'comment',
  regexp: 'string',
  section: 'title',
  'selector-attr': 'attr',
  'selector-class': 'title',
  'selector-id': 'title',
  'selector-pseudo': 'keyword',
  'selector-tag': 'tag',
  string: 'string',
  // Code within a string, such as ${…} in a template literal.
  subst: 'plain',
  symbol: 'number',
  'template-tag': 'keyword',
  'template-variable': 'attr',
  title: 'title',
  type: 'type',
  variable: 'attr',
}

/**
 * The tokens of a text, line by line, in two flat arrays that move between
 * threads without being copied. Line i has the pairs data[index[i]] up to
 * data[index[i + 1]]: the column a token ends at and its kind. Each token
 * starts where the one before it ended; text after the last one is plain.
 */
export interface PackedTokens {
  index: Uint32Array<ArrayBuffer>
  data: Uint16Array<ArrayBuffer>
}

const kindCache = new Map<string, number>()

/** The kind of a span by its class, such as "hljs-title function_"; -1 to keep the one around it. */
function kindOf(className: string): number {
  let kind = kindCache.get(className)
  if (kind === undefined) {
    const scope = className.split(' ')[0].replace(/^hljs-/, '')
    // Class names in a title are types: title.class.
    const name = className.startsWith('hljs-title class_') ? 'type' : scopes[scope]
    kind = name ? TOKEN_KINDS.indexOf(name) : -1
    kindCache.set(className, kind)
  }
  return kind
}

const LT = 60
const AMP = 38
const NEWLINE = 10

/**
 * Packs the HTML highlight.js produces: text with the characters &<>"'
 * escaped, in nested <span class="…"> elements that may run over line ends.
 */
export function packTokens(html: string): PackedTokens {
  const index = [0]
  const data: number[] = []
  const stack: number[] = []
  let kind = 0
  let column = 0
  // Where the token being read starts, on this line.
  let start = 0
  const endToken = () => {
    if (column === start) return
    const n = data.length
    // Adjoining tokens of one kind become one.
    if (n > index[index.length - 1] && data[n - 1] === kind) data[n - 2] = column
    else data.push(column, kind)
    start = column
  }
  const endLine = () => {
    endToken()
    if (data.length > index[index.length - 1] && data[data.length - 1] === 0) data.length -= 2
    index.push(data.length)
    column = start = 0
  }

  for (let i = 0; i < html.length; i++) {
    const c = html.charCodeAt(i)
    if (c === LT) {
      endToken()
      const end = html.indexOf('>', i)
      if (html.charCodeAt(i + 1) === 47 /* / */) {
        kind = stack.pop() ?? 0
      } else {
        stack.push(kind)
        const next = kindOf(html.slice(html.indexOf('"', i) + 1, end - 1))
        if (next >= 0) kind = next
      }
      i = end
    } else if (c === NEWLINE) {
      endLine()
    } else {
      if (c === AMP) i = html.indexOf(';', i)
      column++
    }
  }
  endLine()
  return { index: Uint32Array.from(index), data: Uint16Array.from(data) }
}
