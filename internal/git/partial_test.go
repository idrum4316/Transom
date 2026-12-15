package git

import (
	"errors"
	"math/rand/v2"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// blob is the content of an object such as ":path" (the index's copy), byte
// for byte; ok is false when there is no such object.
func (tr *testRepo) blob(spec string) (content string, ok bool) {
	tr.t.Helper()
	cmd := exec.Command("git", "cat-file", "blob", spec)
	cmd.Dir = tr.Path
	out, err := cmd.Output()
	if err != nil {
		return "", false
	}
	return string(out), true
}

func (tr *testRepo) diffOf(scope, path string) *FileDiff {
	tr.t.Helper()
	return must[*FileDiff](tr.t)(tr.Diff(ctx, DiffRequest{Scope: scope, Path: path}))
}

// pick names the changed lines of d whose text is among texts.
func pick(d *FileDiff, texts ...string) Lines {
	var sel Lines
	for _, h := range d.Hunks {
		for _, l := range h.Lines {
			if !strings.Contains("|"+strings.Join(texts, "|")+"|", "|"+l.Text+"|") {
				continue
			}
			switch l.Kind {
			case LineDeleted:
				sel.Old = append(sel.Old, l.Old)
			case LineAdded:
				sel.New = append(sel.New, l.New)
			}
		}
	}
	return sel
}

// git apply finds each hunk from the side it matches and does not check
// where the other side starts, so the patch text is checked here.
func TestPartialPatchText(t *testing.T) {
	twoHunks := parseRawDiff([]byte(`diff --git a/f b/f
index 1111..2222 100644
--- a/f
+++ b/f
@@ -1,4 +1,5 @@
 a
-b
+B
+B2
 c
 d
@@ -10,3 +11,2 @@
 j
-k
 l
`))
	tests := []struct {
		name    string
		diff    *rawDiff
		path    string
		sel     Lines
		reverse bool
		want    string
	}{
		{
			"forwards, the second hunk moves up by what the first now removes",
			twoHunks, "f", Lines{Old: []int{2, 11}}, false,
			"diff --git a/f b/f\n--- a/f\n+++ b/f\n" +
				"@@ -1,4 +1,3 @@\n a\n-b\n c\n d\n" +
				"@@ -10,3 +9,2 @@\n j\n-k\n l\n",
		},
		{
			"in reverse, the old side is the one worked out",
			twoHunks, "f", Lines{Old: []int{11}, New: []int{2, 3}}, true,
			"diff --git a/f b/f\n--- a/f\n+++ b/f\n" +
				"@@ -1,3 +1,5 @@\n a\n+B\n+B2\n c\n d\n" +
				"@@ -9,3 +11,2 @@\n j\n-k\n l\n",
		},
		{
			"unpicked lines become context or drop out, by direction",
			twoHunks, "f", Lines{New: []int{3}}, false,
			"diff --git a/f b/f\n--- a/f\n+++ b/f\n" +
				"@@ -1,4 +1,5 @@\n a\n b\n+B2\n c\n d\n",
		},
		{
			"some lines of an untracked file",
			parseRawDiff([]byte("diff --git a/n b/n\nnew file mode 100755\nindex 0000..3333\n--- /dev/null\n+++ b/n\n@@ -0,0 +1,3 @@\n+x\n+y\n+z\n")),
			"n", Lines{New: []int{2}}, false,
			"diff --git a/n b/n\nnew file mode 100755\n--- /dev/null\n+++ b/n\n@@ -0,0 +1,1 @@\n+y\n",
		},
		{
			"every line of a deleted file",
			parseRawDiff([]byte("diff --git a/n b/n\ndeleted file mode 100644\nindex 3333..0000\n--- a/n\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-x\n-y\n")),
			"n", Lines{Old: []int{1, 2}}, false,
			"diff --git a/n b/n\ndeleted file mode 100644\n--- a/n\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-x\n-y\n",
		},
		{
			"some lines of a deleted file edit it in place",
			parseRawDiff([]byte("diff --git a/n b/n\ndeleted file mode 100644\nindex 3333..0000\n--- a/n\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-x\n-y\n")),
			"n", Lines{Old: []int{1}}, false,
			"diff --git a/n b/n\n--- a/n\n+++ b/n\n@@ -1,2 +1,1 @@\n-x\n y\n",
		},
		{
			"a line added after a last line that had no newline gives it one",
			parseRawDiff([]byte("diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -1,2 +1,3 @@\n a\n-b\n\\ No newline at end of file\n+b\n+c\n")),
			"f", Lines{New: []int{3}}, false,
			"diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,2 +1,3 @@\n a\n-b\n\\ No newline at end of file\n+b\n+c\n",
		},
		{
			"a last line put back ahead of others gets a newline",
			parseRawDiff([]byte("diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -1,2 +1,3 @@\n a\n-b\n\\ No newline at end of file\n+B\n+C\n")),
			"f", Lines{Old: []int{2}}, true,
			"diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,4 +1,3 @@\n a\n-b\n B\n C\n",
		},
		{
			"names are quoted as git quotes them",
			parseRawDiff([]byte("diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-p\n+q\n")),
			"dir/a \"b\"\tc", Lines{New: []int{1}}, false,
			"diff --git \"a/dir/a \\\"b\\\"\\tc\" \"b/dir/a \\\"b\\\"\\tc\"\n" +
				"--- \"a/dir/a \\\"b\\\"\\tc\"\t\n+++ \"b/dir/a \\\"b\\\"\\tc\"\t\n" +
				"@@ -1,1 +1,2 @@\n p\n+q\n",
		},
	}
	for _, tt := range tests {
		got, err := partialPatch(tt.diff, tt.path, tt.sel, tt.reverse)
		if err != nil {
			t.Errorf("%s: %v", tt.name, err)
			continue
		}
		if got != tt.want {
			t.Errorf("%s:\n got %q\nwant %q", tt.name, got, tt.want)
		}
	}
}

func TestStageLines(t *testing.T) {
	r := newTestRepo(t)
	r.write("f.txt", "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n")
	r.commit("base")
	r.write("f.txt", "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN\neleven\n")

	// Two hunks; take the second, then one line of the first.
	d := r.diffOf("unstaged", "f.txt")
	if len(d.Hunks) != 2 {
		t.Fatalf("want two hunks, got %+v", d.Hunks)
	}
	if err := r.StageLines(ctx, "f.txt", d.Version, pick(d, "ten", "TEN", "eleven")); err != nil {
		t.Fatal(err)
	}
	if got, _ := r.blob(":f.txt"); got != "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN\neleven\n" {
		t.Errorf("after staging the second hunk, index = %q", got)
	}
	// Only the deletion of "one": the replacement stays unstaged.
	d = r.diffOf("unstaged", "f.txt")
	if err := r.StageLines(ctx, "f.txt", d.Version, pick(d, "one")); err != nil {
		t.Fatal(err)
	}
	if got, _ := r.blob(":f.txt"); !strings.HasPrefix(got, "two\n") {
		t.Errorf("after staging a deletion, index = %q", got)
	}
	if d := r.diffOf("unstaged", "f.txt"); d.Additions != 1 || d.Deletions != 0 {
		t.Errorf("left unstaged: +%d -%d, want +1 -0", d.Additions, d.Deletions)
	}

	// An untracked file comes into the index with only the chosen lines,
	// and keeps its mode.
	r.write("new file.sh", "#!/bin/sh\necho one\necho two\n")
	if err := os.Chmod(filepath.Join(r.Path, "new file.sh"), 0o755); err != nil {
		t.Fatal(err)
	}
	d = r.diffOf("unstaged", "new file.sh")
	if err := r.StageLines(ctx, "new file.sh", d.Version, pick(d, "#!/bin/sh", "echo two")); err != nil {
		t.Fatal(err)
	}
	if got, _ := r.blob(":new file.sh"); got != "#!/bin/sh\necho two\n" {
		t.Errorf("partly staged new file = %q", got)
	}
	if mode := r.git("ls-files", "-s", "--", "new file.sh"); !strings.HasPrefix(mode, "100755 ") {
		t.Errorf("mode = %q, want 100755", mode)
	}

	// A deleted file: some lines leave the index, then all of them do,
	// which stages the deletion itself.
	r.write("gone.txt", "a\nb\nc\n")
	r.commit("gone")
	if err := os.Remove(filepath.Join(r.Path, "gone.txt")); err != nil {
		t.Fatal(err)
	}
	d = r.diffOf("unstaged", "gone.txt")
	if err := r.StageLines(ctx, "gone.txt", d.Version, pick(d, "b")); err != nil {
		t.Fatal(err)
	}
	if got, _ := r.blob(":gone.txt"); got != "a\nc\n" {
		t.Errorf("partly staged deletion = %q", got)
	}
	d = r.diffOf("unstaged", "gone.txt")
	if err := r.StageLines(ctx, "gone.txt", d.Version, pick(d, "a", "c")); err != nil {
		t.Fatal(err)
	}
	if _, ok := r.blob(":gone.txt"); ok {
		t.Error("staging every deleted line left the file in the index")
	}

	// A path git quotes in patches.
	r.write("tab\there \"q\".txt", "x\n")
	r.commit("odd name")
	r.write("tab\there \"q\".txt", "x\ny\n")
	d = r.diffOf("unstaged", "tab\there \"q\".txt")
	if err := r.StageLines(ctx, "tab\there \"q\".txt", d.Version, pick(d, "y")); err != nil {
		t.Fatalf("odd name: %v", err)
	}
	if got, _ := r.blob(":tab\there \"q\".txt"); got != "x\ny\n" {
		t.Errorf("odd name = %q", got)
	}
}

func TestUnstageLines(t *testing.T) {
	r := newTestRepo(t)
	r.write("f.txt", "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n")
	r.write("old name.txt", "alpha\nbeta\ngamma\ndelta\nepsilon\n")
	r.write("doomed.txt", "a\nb\nc\n")
	r.commit("base")

	r.write("f.txt", "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nTEN\n")
	r.git("add", "f.txt")
	d := r.diffOf("staged", "f.txt")
	if err := r.UnstageLines(ctx, "f.txt", "", d.Version, pick(d, "one", "ONE")); err != nil {
		t.Fatal(err)
	}
	if got, _ := r.blob(":f.txt"); !strings.HasPrefix(got, "one\n") || !strings.HasSuffix(got, "TEN\n") {
		t.Errorf("after unstaging the first hunk, index = %q", got)
	}
	if got, _ := os.ReadFile(filepath.Join(r.Path, "f.txt")); !strings.HasPrefix(string(got), "ONE\n") {
		t.Errorf("the work tree changed: %q", got)
	}

	// A renamed file keeps its new name when an edit is unstaged.
	r.git("mv", "old name.txt", "new name.txt")
	r.write("new name.txt", "alpha\nbeta\ngamma\ndelta\nepsilon\nzeta\n")
	r.git("add", "new name.txt")
	d = must[*FileDiff](t)(r.Diff(ctx, DiffRequest{Scope: "staged", Path: "new name.txt", OldPath: "old name.txt"}))
	if d.Status != KindRenamed {
		t.Fatalf("rename not detected: %+v", d)
	}
	if err := r.UnstageLines(ctx, "new name.txt", "old name.txt", d.Version, pick(d, "zeta")); err != nil {
		t.Fatal(err)
	}
	if got := r.git("diff", "--cached", "--name-status", "-M", "--", "old name.txt", "new name.txt"); got != "R100\told name.txt\tnew name.txt" {
		t.Errorf("after unstaging the edit of a renamed file: %q", got)
	}

	// A new file: unstaging some lines keeps the rest staged; unstaging all
	// takes the file out of the index.
	r.write("added.txt", "x\ny\nz\n")
	r.git("add", "added.txt")
	d = r.diffOf("staged", "added.txt")
	if err := r.UnstageLines(ctx, "added.txt", "", d.Version, pick(d, "y")); err != nil {
		t.Fatal(err)
	}
	if got, _ := r.blob(":added.txt"); got != "x\nz\n" {
		t.Errorf("partly unstaged new file = %q", got)
	}
	d = r.diffOf("staged", "added.txt")
	if err := r.UnstageLines(ctx, "added.txt", "", d.Version, pick(d, "x", "z")); err != nil {
		t.Fatal(err)
	}
	if _, ok := r.blob(":added.txt"); ok {
		t.Error("unstaging every line of a new file left it in the index")
	}

	// A staged deletion: unstaging some lines puts the file back with them.
	r.git("rm", "-q", "doomed.txt")
	d = r.diffOf("staged", "doomed.txt")
	if err := r.UnstageLines(ctx, "doomed.txt", "", d.Version, pick(d, "a", "c")); err != nil {
		t.Fatal(err)
	}
	if got, _ := r.blob(":doomed.txt"); got != "a\nc\n" {
		t.Errorf("partly unstaged deletion = %q", got)
	}
}

func TestStageLinesEndOfFile(t *testing.T) {
	r := newTestRepo(t)
	// The last line gains a newline and a line follows it. Staging only the
	// new line has to give the old last line its newline too.
	r.write("f.txt", "a\nb")
	r.commit("base")
	r.write("f.txt", "a\nb\nc\n")
	d := r.diffOf("unstaged", "f.txt")
	if err := r.StageLines(ctx, "f.txt", d.Version, pick(d, "c")); err != nil {
		t.Fatal(err)
	}
	if got, _ := r.blob(":f.txt"); got != "a\nb\nc\n" {
		t.Errorf("index = %q", got)
	}

	// The reverse: unstaging a deleted last line that had no newline, while
	// the lines after it stay staged, puts it back with a newline.
	r.git("add", "f.txt")
	r.commit("next")
	r.write("f.txt", "a\nb")
	r.commit("no newline")
	r.write("f.txt", "a\nB\nC\n")
	r.git("add", "f.txt")
	d = r.diffOf("staged", "f.txt")
	if err := r.UnstageLines(ctx, "f.txt", "", d.Version, pick(d, "b")); err != nil {
		t.Fatal(err)
	}
	if got, _ := r.blob(":f.txt"); got != "a\nb\nB\nC\n" {
		t.Errorf("index = %q", got)
	}
}

// A textconv driver renders a file differently for diffs. Staging lines must
// put the file's own text in the index, not the rendering, and the lines
// picked must be numbered as in the file itself.
func TestStageLinesTextconv(t *testing.T) {
	if _, err := exec.LookPath("expand"); err != nil {
		t.Skip("expand is not installed")
	}
	r := newTestRepo(t)
	// The driver turns tabs into spaces and drops nothing else, so the
	// lines around a change still match the index while the change differs.
	r.write(".gitattributes", "*.go diff=tabs\n")
	r.git("config", "diff.tabs.textconv", "expand")
	r.write("f.go", "package f\n\nfunc a() {}\n")
	r.commit("base")
	r.write("f.go", "package f\n\nfunc a() {}\n\nfunc b() {\n\treturn\n}\n")

	d := r.diffOf("unstaged", "f.go")
	if got := pick(d, "\treturn"); len(got.New) != 1 {
		t.Fatalf("the unstaged diff does not show the file's own text: %+v", d.Hunks)
	}
	if err := r.StageLines(ctx, "f.go", d.Version, pick(d, "", "func b() {", "\treturn", "}")); err != nil {
		t.Fatal(err)
	}
	want := "package f\n\nfunc a() {}\n\nfunc b() {\n\treturn\n}\n"
	if got, _ := r.blob(":f.go"); got != want {
		t.Errorf("after staging, index = %q, want %q", got, want)
	}

	// Unstaging takes the same lines back out.
	d = r.diffOf("staged", "f.go")
	if got := pick(d, "\treturn"); len(got.New) != 1 {
		t.Fatalf("the staged diff does not show the file's own text: %+v", d.Hunks)
	}
	if err := r.UnstageLines(ctx, "f.go", "", d.Version, pick(d, "\treturn")); err != nil {
		t.Fatal(err)
	}
	want = "package f\n\nfunc a() {}\n\nfunc b() {\n}\n"
	if got, _ := r.blob(":f.go"); got != want {
		t.Errorf("after unstaging, index = %q, want %q", got, want)
	}
}

func TestStageLinesRefusals(t *testing.T) {
	r := newTestRepo(t)
	r.write("f.txt", "one\ntwo\n")
	r.write("bin.dat", "\x00\x01")
	r.commit("base")
	r.write("f.txt", "one\nTWO\n")
	d := r.diffOf("unstaged", "f.txt")

	if err := r.StageLines(ctx, "f.txt", d.Version, Lines{}); !errors.Is(err, ErrInvalid) {
		t.Errorf("nothing chosen: err = %v", err)
	}
	if err := r.StageLines(ctx, "f.txt", "", pick(d, "TWO")); !errors.Is(err, ErrInvalid) {
		t.Errorf("no version: err = %v", err)
	}
	if err := r.StageLines(ctx, "f.txt", d.Version, Lines{New: []int{1}}); !errors.Is(err, ErrInvalid) {
		t.Errorf("unchanged line chosen: err = %v", err)
	}
	if err := r.StageLines(ctx, "../f.txt", d.Version, pick(d, "TWO")); !errors.Is(err, ErrInvalid) {
		t.Errorf("path outside: err = %v", err)
	}

	// The file changes after its diff was loaded: the line numbers might
	// name other lines now, so nothing is staged.
	r.write("f.txt", "zero\none\nTWO\n")
	if err := r.StageLines(ctx, "f.txt", d.Version, pick(d, "TWO")); !errors.Is(err, ErrStale) {
		t.Errorf("stale: err = %v", err)
	}
	if got, _ := r.blob(":f.txt"); got != "one\ntwo\n" {
		t.Errorf("a stale request changed the index: %q", got)
	}

	r.write("bin.dat", "\x00\x02")
	b := r.diffOf("unstaged", "bin.dat")
	if err := r.StageLines(ctx, "bin.dat", b.Version, Lines{New: []int{1}}); !errors.Is(err, ErrInvalid) {
		t.Errorf("binary: err = %v", err)
	}
}

func TestStageLinesConflict(t *testing.T) {
	r := newTestRepo(t)
	r.write("f.txt", "base\n")
	r.commit("base")
	r.git("switch", "-q", "-c", "topic")
	r.write("f.txt", "topic\n")
	r.commit("topic")
	r.git("switch", "-q", "main")
	r.write("f.txt", "main\n")
	r.commit("main")
	cmd := exec.Command("git", "merge", "topic")
	cmd.Dir = r.Path
	_ = cmd.Run() // stops on the conflict
	d := r.diffOf("unstaged", "f.txt")
	if err := r.StageLines(ctx, "f.txt", d.Version, Lines{New: []int{1}}); !errors.Is(err, ErrInvalid) {
		t.Errorf("conflicted file: err = %v", err)
	}
}

// TestPartialStagingAgreesWithModel stages and unstages random picks of
// random changes, and checks the index against what taking just those
// changes should give, worked out line by line from the two versions.
func TestPartialStagingAgreesWithModel(t *testing.T) {
	r := newTestRepo(t)
	rng := rand.New(rand.NewPCG(7, 42))
	rounds := 40
	if testing.Short() {
		rounds = 8
	}
	for round := range rounds {
		for _, reverse := range []bool{false, true} {
			before, after := randomPair(rng)
			// One side or the other is sometimes missing: a new file, or a
			// deleted one.
			beforeThere, afterThere := true, true
			switch rng.IntN(6) {
			case 0:
				before, beforeThere = "", false
			case 1:
				after, afterThere = "", false
			}
			if before == after {
				continue
			}
			// Each round starts from a clean slate with the file absent
			// from HEAD, the index and the work tree.
			os.Remove(filepath.Join(r.Path, "f.txt"))
			r.commit("reset")
			put := func(content string, present bool) {
				if present {
					r.write("f.txt", content)
				} else {
					os.Remove(filepath.Join(r.Path, "f.txt"))
				}
			}

			// Forwards, before is the index and after the work tree;
			// in reverse, before is HEAD and after the index.
			put(before, beforeThere)
			if beforeThere {
				r.git("add", "--", "f.txt")
				if reverse {
					r.commit("before")
				}
			}
			put(after, afterThere)
			scope := "unstaged"
			if reverse {
				r.git("add", "-A", "--", "f.txt")
				scope = "staged"
			}

			whole := must[*FileDiff](t)(r.Diff(ctx, DiffRequest{Scope: scope, Path: "f.txt", Context: -1}))
			if len(whole.Hunks) == 0 {
				continue
			}
			picked := map[DiffLine]bool{}
			var sel Lines
			total := 0
			for _, l := range whole.Hunks[0].Lines {
				if l.Kind == LineContext {
					continue
				}
				total++
				if rng.IntN(2) == 0 {
					continue
				}
				picked[l] = true
				if l.Kind == LineDeleted {
					sel.Old = append(sel.Old, l.Old)
				} else {
					sel.New = append(sel.New, l.New)
				}
			}
			if len(picked) == 0 {
				continue
			}

			want := modelResult(before, after, whole, picked, reverse)
			// Taking every change makes the index match the other side,
			// created or deleted file and all; taking some leaves a file.
			wantThere := true
			if len(picked) == total {
				wantThere = afterThere
				if reverse {
					wantThere = beforeThere
				}
			}

			var err error
			if reverse {
				err = r.UnstageLines(ctx, "f.txt", "", whole.Version, sel)
			} else {
				err = r.StageLines(ctx, "f.txt", whole.Version, sel)
			}
			if err != nil {
				t.Fatalf("round %d reverse=%v: %v\nbefore %q\nafter  %q\npicked %+v", round, reverse, err, before, after, sel)
			}
			got, there := r.blob(":f.txt")
			if got != want || there != wantThere {
				t.Fatalf("round %d reverse=%v: index = %q (present %v), want %q (present %v)\nbefore %q\nafter  %q\npicked %+v",
					round, reverse, got, there, want, wantThere, before, after, sel)
			}
		}
	}
}

// randomPair makes two versions of a file from a few repeated words, so
// that diffs have runs of changes, moved lines and several hunks; now and
// then without a final newline or with CRLF lines.
func randomPair(rng *rand.Rand) (string, string) {
	words := []string{"alpha", "beta", "gamma", "delta", "alpha", "beta"}
	var before []string
	for range rng.IntN(30) {
		line := words[rng.IntN(len(words))]
		if rng.IntN(12) == 0 {
			line += "\r"
		}
		before = append(before, line)
	}
	var after []string
	for _, line := range before {
		switch rng.IntN(10) {
		case 0:
			// deleted
		case 1:
			after = append(after, strings.ToUpper(line))
		case 2:
			after = append(after, line, words[rng.IntN(len(words))]+"+")
		default:
			after = append(after, line)
		}
	}
	if rng.IntN(5) == 0 {
		after = append(after, "tail")
	}
	join := func(lines []string) string {
		s := strings.Join(lines, "\n")
		if s != "" && rng.IntN(4) != 0 {
			s += "\n"
		}
		return s
	}
	return join(before), join(after)
}

// modelResult is what the index should hold once the picked changes of a
// whole-file diff are taken: going forwards, before with them; in reverse,
// after without them. The text of each line comes from the two versions
// themselves, not from the diff.
func modelResult(before, after string, d *FileDiff, picked map[DiffLine]bool, reverse bool) string {
	split := func(s string) []string { return strings.SplitAfter(s, "\n") }
	oldLines, newLines := split(before), split(after)
	var out []string
	for _, l := range d.Hunks[0].Lines {
		switch {
		case l.Kind == LineContext:
			out = append(out, newLines[l.New-1])
		case l.Kind == LineDeleted && picked[l] == reverse:
			out = append(out, oldLines[l.Old-1])
		case l.Kind == LineAdded && picked[l] != reverse:
			out = append(out, newLines[l.New-1])
		}
	}
	// Only the last line can go without a newline.
	for i := range len(out) - 1 {
		if !strings.HasSuffix(out[i], "\n") {
			out[i] += "\n"
		}
	}
	return strings.Join(out, "")
}
