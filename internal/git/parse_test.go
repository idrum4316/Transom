package git

import (
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
)

func TestParseStatus(t *testing.T) {
	// --porcelain=v2 --branch -z: NUL-terminated entries; a rename carries
	// its original path as a second NUL-terminated field.
	out := strings.Join([]string{
		"# branch.oid 1234567890abcdef",
		"# branch.head feature/x",
		"# branch.upstream origin/feature/x",
		"# branch.ab +2 -1",
		"1 .M N... 100644 100644 100644 aaa bbb README.md",
		"1 M. N... 100644 100644 100644 aaa bbb src/staged file.go",
		"1 MM N... 100644 100644 100644 aaa bbb both.go",
		"2 R. N... 100644 100644 100644 aaa bbb R100 new name.go",
		"old name.go",
		"u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.go",
		"? notes.txt",
		// Submodules: one with another commit checked out, changed files
		// and untracked ones; one with only a new commit staged.
		"1 .M SCMU 160000 160000 160000 aaa aaa vendor/lib",
		"1 M. S... 160000 160000 160000 aaa bbb vendor/other",
		// A repository nested in the work tree.
		"? tools/nested/",
		"",
	}, "\x00")

	st := parseStatus([]byte(out))
	if st.Head != "1234567890abcdef" || st.Branch != "feature/x" || st.Detached {
		t.Errorf("branch info = %q %q detached=%v", st.Head, st.Branch, st.Detached)
	}
	if st.Upstream != "origin/feature/x" || st.Ahead != 2 || st.Behind != 1 {
		t.Errorf("upstream = %q +%d -%d", st.Upstream, st.Ahead, st.Behind)
	}
	want := []FileStatus{
		{Path: "README.md", Unstaged: "modified"},
		{Path: "src/staged file.go", Staged: "modified"},
		{Path: "both.go", Staged: "modified", Unstaged: "modified"},
		{Path: "new name.go", OrigPath: "old name.go", Staged: "renamed"},
		{Path: "conflict.go", Unstaged: "modified", Conflict: true},
		{Path: "notes.txt", Unstaged: "untracked"},
		{Path: "vendor/lib", Unstaged: "modified", Submodule: &SubmoduleStatus{Commit: true, Modified: true, Untracked: true}},
		{Path: "vendor/other", Staged: "modified", Submodule: &SubmoduleStatus{}},
		{Path: "tools/nested", Unstaged: "untracked", Nested: true},
	}
	if !reflect.DeepEqual(st.Files, want) {
		t.Errorf("files =\n %+v\nwant\n %+v", st.Files, want)
	}
}

func TestParseStatusDetachedAndUnborn(t *testing.T) {
	st := parseStatus([]byte("# branch.oid abc\x00# branch.head (detached)\x00"))
	if !st.Detached || st.Branch != "" || st.Head != "abc" {
		t.Errorf("detached: %+v", st)
	}
	st = parseStatus([]byte("# branch.oid (initial)\x00# branch.head main\x00"))
	if st.Head != "" || st.Branch != "main" {
		t.Errorf("unborn: %+v", st)
	}
}

func TestParseDecorations(t *testing.T) {
	refs, head := parseDecorations("HEAD -> refs/heads/main, tag: refs/tags/v1.0, refs/remotes/origin/main, refs/remotes/origin/HEAD, refs/stash")
	if !head {
		t.Error("head not detected")
	}
	want := []Ref{
		{Name: "main", Type: "head", Current: true},
		{Name: "v1.0", Type: "tag"},
		{Name: "origin/main", Type: "remote"},
	}
	if !reflect.DeepEqual(refs, want) {
		t.Errorf("refs = %+v, want %+v", refs, want)
	}

	refs, head = parseDecorations("HEAD, refs/heads/topic")
	if !head || len(refs) != 1 || refs[0].Current {
		t.Errorf("detached HEAD: head=%v refs=%+v", head, refs)
	}
	if refs, head := parseDecorations(""); refs != nil || head {
		t.Errorf("empty: %+v %v", refs, head)
	}
}

func TestParseDiff(t *testing.T) {
	diff := `diff --git a/f.txt b/f.txt
index 111..222 100644
--- a/f.txt
+++ b/f.txt
@@ -1,3 +1,4 @@ func header()
 keep
--- looks like a header
+++ also looks like one
+added
 tail
\ No newline at end of file
@@ -10 +11,0 @@
-gone
diff --git a/other.txt b/other.txt
@@ -1 +1 @@
-x
+y
`
	d := parseDiff([]byte(diff))
	if d.Status != "modified" || d.Binary {
		t.Fatalf("status = %q binary=%v", d.Status, d.Binary)
	}
	if len(d.Hunks) != 2 {
		t.Fatalf("got %d hunks, want 2 (the second file must be ignored)", len(d.Hunks))
	}
	if d.Additions != 2 || d.Deletions != 2 {
		t.Errorf("counts = +%d -%d, want +2 -2", d.Additions, d.Deletions)
	}

	h := d.Hunks[0]
	if h.Section != "func header()" || h.OldStart != 1 || h.OldLines != 3 || h.NewStart != 1 || h.NewLines != 4 {
		t.Errorf("hunk header = %+v", h)
	}
	want := []DiffLine{
		{Kind: "ctx", Old: 1, New: 1, Text: "keep"},
		// Content that resembles a file header is still content.
		{Kind: "del", Old: 2, Text: "-- looks like a header"},
		{Kind: "add", New: 2, Text: "++ also looks like one"},
		{Kind: "add", New: 3, Text: "added"},
		{Kind: "ctx", Old: 3, New: 4, Text: "tail", NoEOL: true},
	}
	if !reflect.DeepEqual(h.Lines, want) {
		t.Errorf("lines =\n %+v\nwant\n %+v", h.Lines, want)
	}

	// "@@ -10 +11,0 @@": a count left out means one line.
	h = d.Hunks[1]
	if h.OldLines != 1 || h.NewLines != 0 || len(h.Lines) != 1 || h.Lines[0].Old != 10 {
		t.Errorf("second hunk = %+v", h)
	}
}

func TestParseDiffKinds(t *testing.T) {
	tests := []struct {
		name, diff, status string
		binary             bool
	}{
		{"added", "diff --git a/n b/n\nnew file mode 100644\n--- /dev/null\n+++ b/n\n@@ -0,0 +1 @@\n+x\n", "added", false},
		{"deleted", "diff --git a/n b/n\ndeleted file mode 100644\n--- a/n\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n", "deleted", false},
		{"renamed", "diff --git a/o b/n\nsimilarity index 100%\nrename from o\nrename to n\n", "renamed", false},
		{"binary", "diff --git a/i.png b/i.png\nindex 1..2 100644\nBinary files a/i.png and b/i.png differ\n", "modified", true},
	}
	for _, tt := range tests {
		d := parseDiff([]byte(tt.diff))
		if d.Status != tt.status || d.Binary != tt.binary {
			t.Errorf("%s: status=%q binary=%v", tt.name, d.Status, d.Binary)
		}
		if d.Submodule != nil {
			t.Errorf("%s: taken for a submodule", tt.name)
		}
	}
}

func TestParseDiffSubmodule(t *testing.T) {
	tests := []struct {
		name, diff, status string
		old, new           string
	}{
		{"moved", "diff --git a/lib b/lib\nindex aaa1..bbb2 160000\n--- a/lib\n+++ b/lib\n@@ -1 +1 @@\n" +
			"-Subproject commit aaa1\n+Subproject commit bbb2-dirty\n", "modified", "aaa1", "bbb2"},
		{"added", "diff --git a/lib b/lib\nnew file mode 160000\nindex 0000..bbb2\n--- /dev/null\n+++ b/lib\n" +
			"@@ -0,0 +1 @@\n+Subproject commit bbb2\n", "added", "", "bbb2"},
		{"removed", "diff --git a/lib b/lib\ndeleted file mode 160000\nindex aaa1..0000\n--- a/lib\n+++ /dev/null\n" +
			"@@ -1 +0,0 @@\n-Subproject commit aaa1\n", "deleted", "aaa1", ""},
	}
	for _, tt := range tests {
		d := parseDiff([]byte(tt.diff))
		s := d.Submodule
		if s == nil {
			t.Errorf("%s: not taken for a submodule", tt.name)
			continue
		}
		if d.Status != tt.status || s.Old != tt.old || s.New != tt.new {
			t.Errorf("%s: status=%q old=%q new=%q", tt.name, d.Status, s.Old, s.New)
		}
		if len(d.Hunks) != 0 || d.Additions != 0 || d.Deletions != 0 {
			t.Errorf("%s: the commit line was counted as text: %+v", tt.name, d)
		}
	}
}

func TestParseDiffCRLFAndLongLines(t *testing.T) {
	long := strings.Repeat("é", maxLineBytes) // two bytes each
	d := parseDiff([]byte("@@ -1 +1,2 @@\n windows\r\n+" + long + "\n"))
	lines := d.Hunks[0].Lines
	if lines[0].Text != "windows" {
		t.Errorf("carriage return kept: %q", lines[0].Text)
	}
	if got := lines[1].Text; !strings.HasSuffix(got, " …") || len(got) > maxLineBytes+8 {
		t.Errorf("long line not bounded: %d bytes", len(got))
	}
}

func TestParseDiffTruncates(t *testing.T) {
	var b strings.Builder
	n := maxDiffLines + 50
	b.WriteString("@@ -0,0 +1," + strconv.Itoa(n) + " @@\n")
	for i := 0; i < n; i++ {
		b.WriteString("+line\n")
	}
	d := parseDiff([]byte(b.String()))
	if !d.Truncated {
		t.Error("expected Truncated")
	}
	if got := len(d.Hunks[0].Lines); got != maxDiffLines {
		t.Errorf("kept %d lines, want %d", got, maxDiffLines)
	}
}

func TestParseRawNumstat(t *testing.T) {
	out := strings.Join([]string{
		":100644 100644 aaa bbb M", "src/a.go",
		":000000 100644 000 ccc A", "new.go",
		":100644 100644 ddd eee R087", "old/name.go", "new/name.go",
		":100644 100644 fff ggg M", "logo.png",
		":160000 160000 hhh iii M", "vendor/lib",
		":160000 000000 jjj 000 D", "vendor/gone",
		"3\t1\tsrc/a.go",
		"10\t0\tnew.go",
		"2\t5\t", "old/name.go", "new/name.go",
		"-\t-\tlogo.png",
		"1\t1\tvendor/lib",
		"0\t1\tvendor/gone",
		"",
	}, "\x00")
	got := parseRawNumstat([]byte(out))
	want := []FileChange{
		{Path: "src/a.go", Status: "modified", Additions: 3, Deletions: 1},
		{Path: "new.go", Status: "added", Additions: 10},
		{Path: "new/name.go", OldPath: "old/name.go", Status: "renamed", Additions: 2, Deletions: 5},
		{Path: "logo.png", Status: "modified", Binary: true},
		{Path: "vendor/lib", Status: "modified", Submodule: true},
		{Path: "vendor/gone", Status: "deleted", Submodule: true},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("files =\n %+v\nwant\n %+v", got, want)
	}
}

func TestDisplayURL(t *testing.T) {
	tests := map[string]string{
		"git@github.com:atlas/atlas-web.git":             "github.com/atlas/atlas-web",
		"https://github.com/atlas/atlas-web.git":         "github.com/atlas/atlas-web",
		"https://user:secret@example.com/team/repo.git/": "example.com/team/repo",
		"ssh://git@example.com:2222/team/repo.git":       "example.com:2222/team/repo",
		"/srv/git/repo.git":                              "/srv/git/repo",
	}
	for in, want := range tests {
		if got := displayURL(in); got != want {
			t.Errorf("displayURL(%q) = %q, want %q", in, got, want)
		}
		if strings.Contains(displayURL(in), "secret") {
			t.Errorf("displayURL(%q) leaks credentials", in)
		}
	}
}

func TestSmallParsers(t *testing.T) {
	if a, b, gone := parseTrack("ahead 2, behind 7"); a != 2 || b != 7 || gone {
		t.Errorf("parseTrack = %d %d %v", a, b, gone)
	}
	if _, _, gone := parseTrack("gone"); !gone {
		t.Error("parseTrack(gone)")
	}
	if got := stashMessage("On feature/x: Coupon edge cases"); got != "Coupon edge cases" {
		t.Errorf("stashMessage = %q", got)
	}
	if got := stashMessage("WIP on main: abc123 Subject"); got != "WIP on main: abc123 Subject" {
		t.Errorf("stashMessage kept = %q", got)
	}
	if got := escapeGlob(`a*b?[c]\`); got != `a\*b\?\[c\]\\` {
		t.Errorf("escapeGlob = %q", got)
	}
	if n := countLines([]byte("a\nb\nc")); n != 3 {
		t.Errorf("countLines without trailing newline = %d", n)
	}
	if n := countLines([]byte("a\nb\n")); n != 2 {
		t.Errorf("countLines = %d", n)
	}
}

func TestInputChecks(t *testing.T) {
	for _, p := range []string{"", "/etc/passwd", "../outside", "a/../../b", "x\x00y"} {
		if checkPath(p) == nil {
			t.Errorf("checkPath(%q) accepted", p)
		}
	}
	for _, p := range []string{"README.md", "src/a b.go", "a/../b", ":(glob)odd-but-literal", "-dash.txt"} {
		if err := checkPath(p); err != nil {
			t.Errorf("checkPath(%q) = %v", p, err)
		}
	}
	for _, r := range []string{"", "-rf", "--upload-pack=x", "a b", "a\nb"} {
		if checkRev(r) == nil {
			t.Errorf("checkRev(%q) accepted", r)
		}
	}
	for _, r := range []string{"HEAD", "main", "feature/x", "abc123^{commit}", "stash@{0}"} {
		if err := checkRev(r); err != nil {
			t.Errorf("checkRev(%q) = %v", r, err)
		}
	}
}

// TestChangeKinds checks that every status letter maps into ChangeKinds, the
// values the web client's ChangeKind type allows.
func TestChangeKinds(t *testing.T) {
	for c := 0; c < 256; c++ {
		if k := changeKind(byte(c)); k != "" && !slices.Contains(ChangeKinds, k) {
			t.Errorf("changeKind(%q) = %q, which ChangeKinds lacks", c, k)
		}
	}
}
