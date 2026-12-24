package git

import (
	"errors"
	"slices"
	"testing"
)

func comparedPaths(c *Comparison) []string {
	paths := []string{}
	for _, f := range c.Files {
		paths = append(paths, f.Path)
	}
	slices.Sort(paths)
	return paths
}

func subjectsOf(commits []Commit) []string {
	s := []string{}
	for _, c := range commits {
		s = append(s, c.Subject)
	}
	return s
}

func TestCompare(t *testing.T) {
	r := newTestRepo(t)
	r.write("base.txt", "base\n")
	root := r.commit("root")
	r.git("checkout", "-q", "-b", "feature")
	r.write("one.txt", "1\n")
	one := r.commit("one")
	r.write("two.txt", "2\n")
	r.write("base.txt", "base\nmore\n")
	two := r.commit("two")
	r.git("checkout", "-q", "main")
	r.write("trunk.txt", "t\n")
	trunk := r.commit("trunk")

	tests := []struct {
		name, from, to, mode string
		wantMode, base       string
		files, ahead, behind []string
	}{
		{"branches since they diverged", "main", "refs/heads/feature", "",
			CompareMergeBase, root, []string{"base.txt", "one.txt", "two.txt"}, []string{"two", "one"}, []string{"trunk"}},
		{"branches directly", "main", "feature", CompareDirect,
			CompareDirect, trunk, []string{"base.txt", "one.txt", "trunk.txt", "two.txt"}, []string{"two", "one"}, []string{"trunk"}},
		{"two commits", one, two, CompareDirect,
			CompareDirect, one, []string{"base.txt", "two.txt"}, []string{"two"}, []string{}},
		{"a range takes in its first commit", one, two, CompareRange,
			CompareRange, root, []string{"base.txt", "one.txt", "two.txt"}, []string{"two", "one"}, []string{}},
		{"a range from the root commit", root, one, CompareRange,
			CompareRange, r.emptyTreeHash(ctx), []string{"base.txt", "one.txt"}, []string{"one", "root"}, []string{}},
		{"a range of one commit", one, one, CompareRange,
			CompareRange, root, []string{"one.txt"}, []string{"one"}, []string{}},
		{"no range between branches", trunk, two, CompareRange,
			CompareDirect, trunk, []string{"base.txt", "one.txt", "trunk.txt", "two.txt"}, []string{"two", "one"}, []string{"trunk"}},
		{"the same commit", "main", "main", "",
			CompareMergeBase, trunk, []string{}, []string{}, []string{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c := must[*Comparison](t)(r.Compare(ctx, tt.from, tt.to, tt.mode))
			if c.Mode != tt.wantMode || c.Base != tt.base {
				t.Errorf("mode %s base %s, want %s %s", c.Mode, c.Base, tt.wantMode, tt.base)
			}
			if got := comparedPaths(c); !slices.Equal(got, tt.files) {
				t.Errorf("files = %v, want %v", got, tt.files)
			}
			// The commits share a timestamp, so parents order them.
			if got := subjectsOf(c.AheadCommits); !slices.Equal(got, tt.ahead) || c.Ahead != len(tt.ahead) {
				t.Errorf("ahead = %d %v, want %v", c.Ahead, got, tt.ahead)
			}
			if got := subjectsOf(c.BehindCommits); !slices.Equal(got, tt.behind) || c.Behind != len(tt.behind) {
				t.Errorf("behind = %d %v, want %v", c.Behind, got, tt.behind)
			}
			// Every file listed has a diff against the base given.
			for _, f := range c.Files {
				d := must[*FileDiff](t)(r.Diff(ctx, DiffRequest{Base: c.Base, Commit: c.To, Path: f.Path, OldPath: f.OldPath}))
				if d.Additions != f.Additions || d.Deletions != f.Deletions || d.Status != f.Status {
					t.Errorf("diff of %s is %s +%d -%d, listed as %+v", f.Path, d.Status, d.Additions, d.Deletions, f)
				}
			}
		})
	}

	for _, rev := range []string{"", "nope", "--all", "^main", "main..feature", "HEAD:base.txt"} {
		if _, err := r.Compare(ctx, "main", rev, ""); !errors.Is(err, ErrInvalid) {
			t.Errorf("comparing with %q: %v, want ErrInvalid", rev, err)
		}
	}
}

func TestCompareUnrelated(t *testing.T) {
	r := newTestRepo(t)
	r.write("a.txt", "a\n")
	a := r.commit("a")
	r.git("checkout", "-q", "--orphan", "other")
	r.git("mv", "a.txt", "b.txt")
	r.write("b.txt", "entirely different\n")
	r.commit("b")
	c := must[*Comparison](t)(r.Compare(ctx, "main", "other", ""))
	if c.Mode != CompareDirect || c.Base != a || c.Ahead != 1 || c.Behind != 1 || len(c.Files) != 2 {
		t.Errorf("comparison = %+v", c)
	}
}
