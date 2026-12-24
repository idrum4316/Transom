/**
 * Which grammar highlights a file, by its name. The names are highlight.js's;
 * worker.ts loads each grammar, as its own chunk, the first time it is needed.
 */
const byExtension = {
  bash: 'sh bash zsh ksh bats',
  c: 'c h',
  clojure: 'clj cljs cljc edn',
  cmake: 'cmake',
  cpp: 'cc cpp cxx c++ hh hpp hxx h++ ino',
  csharp: 'cs csx',
  css: 'css',
  dart: 'dart',
  diff: 'diff patch',
  dockerfile: 'dockerfile',
  dos: 'bat cmd',
  elixir: 'ex exs',
  erlang: 'erl hrl',
  fsharp: 'fs fsi fsx',
  go: 'go',
  gradle: 'gradle',
  graphql: 'graphql gql',
  groovy: 'groovy',
  haskell: 'hs',
  ini: 'ini toml cfg conf editorconfig gitconfig gitmodules',
  java: 'java',
  javascript: 'js jsx mjs cjs',
  json: 'json jsonc json5 webmanifest map',
  julia: 'jl',
  kotlin: 'kt kts',
  less: 'less',
  lua: 'lua',
  makefile: 'mk mak',
  markdown: 'md markdown mdx',
  nix: 'nix',
  objectivec: 'm mm',
  ocaml: 'ml mli',
  perl: 'pl pm',
  php: 'php phtml',
  powershell: 'ps1 psm1 psd1',
  properties: 'properties env',
  protobuf: 'proto',
  python: 'py pyi pyw',
  r: 'r',
  ruby: 'rb rake gemspec ru',
  rust: 'rs',
  scala: 'scala sbt sc',
  scss: 'scss',
  sql: 'sql',
  swift: 'swift',
  typescript: 'ts tsx mts cts',
  vim: 'vim',
  xml: 'xml html htm xhtml svg vue svelte xsd xsl xslt plist csproj vbproj fsproj props targets',
  yaml: 'yaml yml',
} as const

export type Language = keyof typeof byExtension

const extensions = new Map<string, Language>()
for (const [language, list] of Object.entries(byExtension)) {
  for (const ext of list.split(' ')) extensions.set(ext, language as Language)
}

/** Files known by their whole name, in lower case. */
const names = new Map<string, Language>([
  ['dockerfile', 'dockerfile'],
  ['containerfile', 'dockerfile'],
  ['makefile', 'makefile'],
  ['gnumakefile', 'makefile'],
  ['cmakelists.txt', 'cmake'],
  ['gemfile', 'ruby'],
  ['rakefile', 'ruby'],
  ['podfile', 'ruby'],
  ['vagrantfile', 'ruby'],
  ['jenkinsfile', 'groovy'],
  ['cargo.lock', 'ini'],
  ['poetry.lock', 'ini'],
  ['.bashrc', 'bash'],
  ['.bash_profile', 'bash'],
  ['.profile', 'bash'],
  ['.zshrc', 'bash'],
  ['.vimrc', 'vim'],
  ['.babelrc', 'json'],
  ['.eslintrc', 'json'],
  ['.prettierrc', 'json'],
])

/** The language of the file at path, or undefined to leave it plain. */
export function languageOf(path: string): Language | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  const known = names.get(name)
  if (known) return known
  // Dockerfile.dev, Makefile.am, .env.local
  const stem = /^(dockerfile|makefile|\.env)\./.exec(name)?.[1]
  if (stem) return stem === '.env' ? 'properties' : (stem as Language)
  const dot = name.lastIndexOf('.')
  return dot < 0 ? undefined : extensions.get(name.slice(dot + 1))
}
