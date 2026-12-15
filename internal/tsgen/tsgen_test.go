package tsgen

import (
	"strings"
	"testing"
)

type Base struct {
	ID string `json:"id"`
}

type Sample struct {
	Base
	Name     string           `json:"name"`
	Kind     string           `json:"kind" ts:"Kind"`
	Optional *int             `json:"optional,omitempty"`
	Zero     bool             `json:"zero,omitzero"`
	Tags     []string         `json:"tags"`
	Kinds    []string         `json:"kinds" ts:"Kind[]"`
	Inner    Inner            `json:"inner"`
	Extra    map[string]Inner `json:"extra"`
	Any      any              `json:"any"`
	Dashed   string           `json:"dashed-name"`
	Untagged int
	Skipped  string `json:"-"`
	hidden   string
	Quoted   int64             `json:"quoted,string"`
	Nested   [][]Inner         `json:"nested"`
	Raw      map[string]string `json:"raw,omitempty"`
}

type Inner struct {
	Value float64 `json:"value"`
}

func TestGenerate(t *testing.T) {
	g := Generator{
		Header: "Line one.\nLine two.",
		Docs: map[string]string{
			"tsgen.Sample":      "Sample is a sample.",
			"tsgen.Sample.Name": "Name is\nthe name.",
		},
	}
	g.Enum("Kind", "A kind.", "a", "it's")
	g.Type(&Sample{})
	out, err := g.Generate()
	if err != nil {
		t.Fatal(err)
	}
	want := `// Line one.
// Line two.

/** A kind. */
export type Kind = 'a' | 'it\'s'

export interface Base {
  id: string
}

export interface Inner {
  value: number
}

/** Sample is a sample. */
export interface Sample extends Base {
  /**
   * Name is
   * the name.
   */
  name: string
  kind: Kind
  optional?: number
  zero?: boolean
  tags: string[]
  kinds: Kind[]
  inner: Inner
  extra: Record<string, Inner>
  any: unknown
  "dashed-name": string
  Untagged: number
  quoted: string
  nested: Inner[][]
  raw?: Record<string, string>
}
`
	if string(out) != want {
		t.Errorf("got:\n%s\nwant:\n%s", out, want)
	}
}

func TestGenerateErrors(t *testing.T) {
	for name, tc := range map[string]struct {
		v    any
		want string
	}{
		"anonymous": {struct {
			Sample
		}{}, "anonymous struct"},
		"not a struct": {3, "only struct types"},
		"bad override": {badOverride{}, "not a declared enum"},
		"bytes":        {withBytes{}, "base64"},
		"int keys":     {intKeys{}, "map keys"},
	} {
		g := Generator{}
		g.Type(tc.v)
		if _, err := g.Generate(); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err = %v, want %q", name, err, tc.want)
		}
	}
}

type badOverride struct {
	K string `json:"k" ts:"Nope"`
}

type withBytes struct {
	B []byte `json:"b"`
}

type intKeys struct {
	M map[int]string `json:"m"`
}

func TestGenerateNameCollision(t *testing.T) {
	type Inner struct {
		Other bool `json:"other"`
	}
	type Both struct {
		A Inner    `json:"a"`
		B TopLevel `json:"b"`
	}
	g := Generator{}
	g.Type(Both{})
	if _, err := g.Generate(); err == nil || !strings.Contains(err.Error(), "both be named Inner") {
		t.Errorf("err = %v, want a name collision", err)
	}
}

// TopLevel refers to the package's Inner, which TestGenerateNameCollision
// shadows.
type TopLevel struct {
	I Inner `json:"i"`
}
