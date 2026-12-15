// Package tsgen writes TypeScript declarations for Go types, following the
// rules encoding/json uses to marshal them. It exists so the web client's
// API types are generated from the Go structs the server encodes, rather
// than copied by hand.
//
// Struct fields map as encoding/json names them; omitempty and omitzero
// fields are optional. A field tagged ts:"Name" is given the TypeScript type
// Name instead, which must be an enum declared with [Generator.Enum]: that is
// how a Go string with a fixed set of values becomes a string union.
package tsgen

import (
	"bytes"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
)

// Generator collects enums and types and renders them as one module.
type Generator struct {
	// Header is written first, one comment line per line.
	Header string
	// Docs holds doc comments by "pkg.Type" and "pkg.Type.Field", where pkg
	// is the last element of the package path. See [ParseDocs].
	Docs map[string]string

	enums []enum
	roots []reflect.Type
}

type enum struct {
	name, doc string
	values    []string
}

// Enum declares a string union type. Fields name it with a ts tag.
func (g *Generator) Enum(name, doc string, values ...string) {
	g.enums = append(g.enums, enum{name, doc, values})
}

// Type declares the struct type of v, and every struct type it refers to.
// v may be a pointer to the struct.
func (g *Generator) Type(v any) {
	g.roots = append(g.roots, reflect.TypeOf(v))
}

// Generate renders every declared type.
func (g *Generator) Generate() ([]byte, error) {
	r := &render{g: g, names: map[string]reflect.Type{}, enums: map[string]bool{}}
	for _, line := range strings.Split(strings.TrimSpace(g.Header), "\n") {
		r.printf("// %s\n", line)
	}
	for _, e := range g.enums {
		if r.enums[e.name] {
			return nil, fmt.Errorf("enum %s declared twice", e.name)
		}
		r.enums[e.name] = true
		r.printf("\n%s", jsDoc(e.doc, ""))
		quoted := make([]string, len(e.values))
		for i, v := range e.values {
			quoted[i] = "'" + strings.NewReplacer(`\`, `\\`, `'`, `\'`).Replace(v) + "'"
		}
		r.printf("export type %s = %s\n", e.name, strings.Join(quoted, " | "))
	}
	for _, t := range g.roots {
		if err := r.declare(deref(t)); err != nil {
			return nil, err
		}
	}
	return r.buf.Bytes(), nil
}

type render struct {
	g     *Generator
	buf   bytes.Buffer
	names map[string]reflect.Type
	enums map[string]bool
}

func (r *render) printf(format string, args ...any) { fmt.Fprintf(&r.buf, format, args...) }

func deref(t reflect.Type) reflect.Type {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	return t
}

func docKey(t reflect.Type) string { return path.Base(t.PkgPath()) + "." + t.Name() }

// declare writes t as an interface, after the struct types it refers to.
func (r *render) declare(t reflect.Type) error {
	if t.Kind() != reflect.Struct {
		return fmt.Errorf("%s: only struct types can be declared", t)
	}
	if t.Name() == "" {
		return fmt.Errorf("anonymous struct %s: give it a name", t)
	}
	if prev, ok := r.names[t.Name()]; ok {
		if prev != t {
			return fmt.Errorf("%s and %s would both be named %s", prev, t, t.Name())
		}
		return nil
	}
	if r.enums[t.Name()] {
		return fmt.Errorf("%s has the name of an enum", t)
	}
	r.names[t.Name()] = t

	var extends []string
	var fields []field
	for i := range t.NumField() {
		sf := t.Field(i)
		tag := sf.Tag.Get("json")
		if tag == "-" || (!sf.IsExported() && !sf.Anonymous) {
			continue
		}
		name, opts, _ := strings.Cut(tag, ",")
		if sf.Anonymous && name == "" {
			// encoding/json promotes the fields of an untagged embedded
			// struct, which TypeScript says with extends.
			et := deref(sf.Type)
			if et.Kind() != reflect.Struct {
				return fmt.Errorf("%s.%s: only structs can be embedded", t, sf.Name)
			}
			if err := r.declare(et); err != nil {
				return err
			}
			extends = append(extends, et.Name())
			continue
		}
		if !sf.IsExported() {
			continue
		}
		if name == "" {
			name = sf.Name
		}
		var ts string
		if override := sf.Tag.Get("ts"); override != "" {
			if !r.enums[strings.TrimSuffix(override, "[]")] {
				return fmt.Errorf("%s.%s: ts tag names %q, which is not a declared enum", t, sf.Name, override)
			}
			ts = override
		} else {
			var err error
			if ts, err = r.typeOf(sf.Type); err != nil {
				return fmt.Errorf("%s.%s: %w", t, sf.Name, err)
			}
		}
		if strings.Contains(opts, "string") {
			ts = "string"
		}
		optional := false
		for _, o := range strings.Split(opts, ",") {
			optional = optional || o == "omitempty" || o == "omitzero"
		}
		fields = append(fields, field{
			name:     name,
			ts:       ts,
			optional: optional,
			doc:      r.g.Docs[docKey(t)+"."+sf.Name],
		})
	}

	r.printf("\n%s", jsDoc(r.g.Docs[docKey(t)], ""))
	r.printf("export interface %s ", t.Name())
	if len(extends) > 0 {
		r.printf("extends %s ", strings.Join(extends, ", "))
	}
	r.printf("{\n")
	for _, f := range fields {
		r.buf.WriteString(jsDoc(f.doc, "  "))
		q := ""
		if f.optional {
			q = "?"
		}
		r.printf("  %s%s: %s\n", propName(f.name), q, f.ts)
	}
	r.printf("}\n")
	return nil
}

type field struct {
	name, ts, doc string
	optional      bool
}

// typeOf names t in TypeScript, declaring the struct types it refers to.
func (r *render) typeOf(t reflect.Type) (string, error) {
	switch t.Kind() {
	case reflect.Pointer:
		return r.typeOf(t.Elem())
	case reflect.String:
		return "string", nil
	case reflect.Bool:
		return "boolean", nil
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
		reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64,
		reflect.Float32, reflect.Float64:
		return "number", nil
	case reflect.Interface:
		return "unknown", nil
	case reflect.Slice, reflect.Array:
		if t.Elem().Kind() == reflect.Uint8 {
			return "", fmt.Errorf("byte slices encode as base64; use a string")
		}
		elem, err := r.typeOf(t.Elem())
		if err != nil {
			return "", err
		}
		if strings.ContainsAny(elem, " |") {
			elem = "(" + elem + ")"
		}
		return elem + "[]", nil
	case reflect.Map:
		if t.Key().Kind() != reflect.String {
			return "", fmt.Errorf("map keys must be strings")
		}
		elem, err := r.typeOf(t.Elem())
		if err != nil {
			return "", err
		}
		return "Record<string, " + elem + ">", nil
	case reflect.Struct:
		if err := r.declare(t); err != nil {
			return "", err
		}
		return t.Name(), nil
	}
	return "", fmt.Errorf("unsupported type %s", t)
}

func propName(name string) string {
	for i, c := range name {
		if !(c == '_' || c == '$' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || i > 0 && c >= '0' && c <= '9') {
			return strconv.Quote(name)
		}
	}
	return name
}

// jsDoc formats a Go doc comment as a JSDoc block indented by indent.
func jsDoc(doc, indent string) string {
	doc = strings.TrimSpace(doc)
	if doc == "" {
		return ""
	}
	lines := strings.Split(doc, "\n")
	if len(lines) == 1 {
		return indent + "/** " + lines[0] + " */\n"
	}
	var b strings.Builder
	b.WriteString(indent + "/**\n")
	for _, l := range lines {
		b.WriteString(strings.TrimRight(indent+" * "+l, " ") + "\n")
	}
	b.WriteString(indent + " */\n")
	return b.String()
}

// ParseDocs reads the doc comments of the struct types, and of their fields,
// in the Go packages in dirs, keyed as [Generator.Docs] expects.
func ParseDocs(dirs ...string) (map[string]string, error) {
	docs := map[string]string{}
	fset := token.NewFileSet()
	for _, dir := range dirs {
		entries, err := os.ReadDir(dir)
		if err != nil {
			return nil, err
		}
		for _, e := range entries {
			name := e.Name()
			if e.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
				continue
			}
			f, err := parser.ParseFile(fset, filepath.Join(dir, name), nil, parser.ParseComments)
			if err != nil {
				return nil, err
			}
			pkg := f.Name.Name
			for _, decl := range f.Decls {
				gd, ok := decl.(*ast.GenDecl)
				if !ok || gd.Tok != token.TYPE {
					continue
				}
				for _, spec := range gd.Specs {
					ts := spec.(*ast.TypeSpec)
					st, ok := ts.Type.(*ast.StructType)
					if !ok {
						continue
					}
					cg := ts.Doc
					if cg == nil && len(gd.Specs) == 1 {
						cg = gd.Doc
					}
					key := pkg + "." + ts.Name.Name
					docs[key] = docText(cg)
					for _, fl := range st.Fields.List {
						for _, n := range fl.Names {
							docs[key+"."+n.Name] = docText(fl.Doc)
						}
					}
				}
			}
		}
	}
	return docs, nil
}

// docText is the text of a doc comment, line breaks kept.
func docText(cg *ast.CommentGroup) string {
	if cg == nil {
		return ""
	}
	return strings.TrimSpace(cg.Text())
}
