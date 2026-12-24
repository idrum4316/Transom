package git

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	maxDiffBytes   = 8 << 20
	maxDiffLines   = 10000
	maxLineBytes   = 3000
	maxCountedBlob = 16 << 20
	// fullContext asks git for enough context to show the whole file.
	fullContext = 1000000
)

// DiffLine is one line of a hunk. Kind is "ctx", "add" or "del".
type DiffLine struct {
	Kind  string `json:"kind" ts:"DiffLineKind"`
	Old   int    `json:"old,omitempty"`
	New   int    `json:"new,omitempty"`
	Text  string `json:"text"`
	NoEOL bool   `json:"noEol,omitempty"`
}

// DiffHunk is a contiguous block of changes with its context.
type DiffHunk struct {
	OldStart int        `json:"oldStart"`
	OldLines int        `json:"oldLines"`
	NewStart int        `json:"newStart"`
	NewLines int        `json:"newLines"`
	Section  string     `json:"section,omitempty"`
	Lines    []DiffLine `json:"lines"`
}

// FileDiff is the parsed diff of a single file.
type FileDiff struct {
	Path      string     `json:"path"`
	OldPath   string     `json:"oldPath,omitempty"`
	Status    string     `json:"status" ts:"ChangeKind"`
	Binary    bool       `json:"binary,omitempty"`
	Additions int        `json:"additions"`
	Deletions int        `json:"deletions"`
	Hunks     []DiffHunk `json:"hunks"`
	Truncated bool       `json:"truncated,omitempty"`
	// NewTotal is the number of lines in the new version of the file, or 0
	// when unknown. It lets the viewer say how many lines follow the last
	// hunk.
	NewTotal int `json:"newTotal,omitempty"`
	// Version names the two contents compared, by git's object ids. A
	// request to stage or unstage some of this diff's lines quotes it, and
	// is refused if the file has changed since. Empty when only the file's
	// name or mode changed.
	Version string `json:"version,omitempty"`
	// Submodule is set when the path is a submodule, which has no lines to
	// show: it is what changed in their place.
	Submodule *SubmoduleDiff `json:"submodule,omitempty"`
	// Nested is set on an untracked directory that holds a repository of
	// its own, which has no diff.
	Nested bool `json:"nested,omitempty"`
}

// DiffRequest selects which diff to produce. With Commit set, the commit is
// compared against Base, or its first parent without one. Otherwise Scope picks the working copy
// comparison: "staged" (HEAD to index) or "unstaged" (index to work tree).
type DiffRequest struct {
	Commit string
	// Base is the commit or tree to compare Commit against, such as a
	// Comparison's.
	Base             string
	Scope            string
	Path             string
	OldPath          string
	IgnoreWhitespace bool
	// Context is the number of context lines; negative means the whole file.
	Context int
}

// diffCommand is the git diff that answers a DiffRequest.
type diffCommand struct {
	args []string
	opts cmdOpts
	// newBlob names the object holding the new side, and newFile the file,
	// for counting its lines.
	newBlob, newFile string
	// conflicted is set for an unmerged path, whose unstaged diff is taken
	// against HEAD.
	conflicted bool
	// untracked is set for a path not in the index, whose unstaged diff is
	// taken against nothing.
	untracked bool
	// gitlink is the commit the index records for a submodule, in a diff of
	// the work tree. That diff is empty when the submodule has only
	// untracked files, so its output cannot tell.
	gitlink string
	// nested is set for an untracked directory holding a repository of its
	// own, which has no diff to run.
	nested bool
}

func (r *Repo) diffCommand(ctx context.Context, req DiffRequest) (*diffCommand, error) {
	if err := checkPath(req.Path); err != nil {
		return nil, err
	}
	if req.OldPath != "" {
		if err := checkPath(req.OldPath); err != nil {
			return nil, err
		}
	}
	lines := req.Context
	switch {
	case lines < 0:
		lines = fullContext
	case lines == 0:
		lines = 3
	}
	// --full-index puts whole object ids on the index line: the Version.
	// --submodule=short overrides diff.submodule, which as log or diff
	// prints a submodule's commits or the diffs of its files instead of the
	// one line naming its commit, with no header to tell it is a submodule.
	c := &diffCommand{
		args: []string{"diff", "--no-color", "--no-ext-diff", "--submodule=short", "--full-index", "-M", "-U" + strconv.Itoa(lines)},
		opts: cmdOpts{maxOutput: maxDiffBytes, literal: true},
	}
	if req.IgnoreWhitespace {
		c.args = append(c.args, "-w")
	}
	paths := []string{"--", req.Path}
	if req.OldPath != "" && req.OldPath != req.Path {
		paths = append(paths, req.OldPath)
	}

	switch {
	case req.Commit != "":
		if err := checkRev(req.Commit); err != nil {
			return nil, err
		}
		base := req.Base
		if base != "" {
			if err := checkRev(base); err != nil {
				return nil, err
			}
		} else {
			parents, err := r.parents(ctx, req.Commit)
			if err != nil {
				return nil, err
			}
			base = r.emptyTreeHash(ctx)
			if len(parents) > 0 {
				base = parents[0]
			}
		}
		c.args = append(c.args, base, req.Commit)
		c.newBlob = req.Commit + ":" + req.Path
	// A working-copy diff shows the file's own text, not a textconv
	// driver's rendering of it: staging lines builds a patch from this diff
	// and applies it to the index, which would take in the rendered text.
	case req.Scope == "staged":
		c.args = append(c.args, "--no-textconv", "--cached")
		c.newBlob = ":" + req.Path
	case req.Scope == "unstaged":
		c.args = append(c.args, "--no-textconv")
		c.newFile = filepath.Join(r.Path, filepath.FromSlash(req.Path))
		entry, err := r.indexState(ctx, req.Path)
		if err != nil {
			return nil, err
		}
		c.gitlink = entry.gitlink
		switch {
		case entry.conflicted:
			// A plain diff of an unmerged path is a combined diff; show
			// the work tree against HEAD instead, conflict markers and all.
			c.args = append(c.args, "HEAD")
			c.conflicted = true
		case !entry.staged:
			if fi, err := os.Lstat(c.newFile); err == nil && fi.IsDir() {
				if _, err := os.Lstat(filepath.Join(c.newFile, ".git")); err != nil {
					return nil, invalidf("%s is a directory", req.Path)
				}
				c.nested = true
			}
			c.untracked = true
			c.args = append(c.args, "--no-index")
			paths = []string{"--", os.DevNull, req.Path}
			c.opts.okExit = []int{1}
		}
	default:
		return nil, invalidf("diff needs a commit or a scope")
	}
	c.args = append(c.args, paths...)
	return c, nil
}

// Diff produces the diff of one file.
func (r *Repo) Diff(ctx context.Context, req DiffRequest) (*FileDiff, error) {
	c, err := r.diffCommand(ctx, req)
	if err != nil {
		return nil, err
	}
	if c.nested {
		return &FileDiff{Path: req.Path, Status: KindUntracked, Hunks: []DiffHunk{}, Nested: true}, nil
	}
	out, err := r.readOpts(ctx, c.opts, c.args...)
	truncated := errors.Is(err, errTruncated)
	if err != nil && !truncated {
		return nil, err
	}
	d := parseDiff(out)
	d.Path, d.OldPath = req.Path, req.OldPath
	if d.OldPath == d.Path {
		d.OldPath = ""
	}
	d.Truncated = d.Truncated || truncated

	if d.Submodule == nil && c.gitlink != "" {
		// The submodule has the recorded commit checked out, so git prints
		// no index line to mark it as one: nothing at all when it has only
		// untracked files, and when its files have changes, its commit line
		// against the same line with "-dirty" added, which parsed as text.
		d.Hunks, d.Additions, d.Deletions = []DiffHunk{}, 0, 0
		d.Submodule = &SubmoduleDiff{Old: c.gitlink, New: c.gitlink, Commits: []SubmoduleCommit{}}
	}
	if s := d.Submodule; s != nil {
		if err := r.listSubmoduleCommits(ctx, req.Path, s); err != nil {
			return nil, err
		}
		if req.Scope == "unstaged" {
			if err := r.submoduleContent(ctx, req.Path, s); err != nil {
				return nil, err
			}
		}
		return d, nil
	}

	if !d.Binary && d.Status != KindDeleted && len(d.Hunks) > 0 {
		switch {
		case c.newFile != "":
			d.NewTotal = countFileLines(c.newFile)
		case c.newBlob != "":
			d.NewTotal = r.countBlobLines(ctx, c.newBlob)
		}
	}
	return d, nil
}

// indexEntry is what the index holds for a path.
type indexEntry struct {
	// staged is set when the path is in the index, and conflicted when it
	// is there unmerged.
	staged, conflicted bool
	// gitlink is the commit recorded for the path when it is a submodule.
	gitlink string
}

// indexState reports what the index holds for path.
func (r *Repo) indexState(ctx context.Context, path string) (indexEntry, error) {
	var e indexEntry
	out, err := r.readOpts(ctx, cmdOpts{literal: true}, "ls-files", "--stage", "-z", "--", path)
	if err != nil {
		return e, err
	}
	for _, entry := range strings.Split(string(out), "\x00") {
		// <mode> <object> <stage>\t<path>
		meta, _, ok := strings.Cut(entry, "\t")
		if !ok {
			continue
		}
		e.staged = true
		fields := strings.Fields(meta)
		if len(fields) != 3 {
			continue
		}
		if fields[2] != "0" {
			e.conflicted = true
		} else if fields[0] == gitlinkMode {
			e.gitlink = fields[1]
		}
	}
	return e, nil
}

// submoduleContent sets s.Modified and s.Untracked from what git status
// reports of the submodule at path.
func (r *Repo) submoduleContent(ctx context.Context, path string, s *SubmoduleDiff) error {
	out, err := r.readOpts(ctx, cmdOpts{literal: true}, "status", "--porcelain=v2", "-z", "--untracked-files=all", "--", path)
	if err != nil {
		return err
	}
	for _, f := range parseStatus(out).Files {
		if f.Path == path && f.Submodule != nil {
			s.Modified, s.Untracked = f.Submodule.Modified, f.Submodule.Untracked
		}
	}
	return nil
}

func countLines(data []byte) int {
	if len(data) == 0 {
		return 0
	}
	n := bytes.Count(data, []byte{'\n'})
	if data[len(data)-1] != '\n' {
		n++
	}
	return n
}

func (r *Repo) countBlobLines(ctx context.Context, object string) int {
	out, err := r.readOpts(ctx, cmdOpts{maxOutput: maxCountedBlob}, "cat-file", "blob", object)
	if err != nil {
		return 0
	}
	return countLines(out)
}

func countFileLines(name string) int {
	fi, err := os.Lstat(name)
	if err != nil || !fi.Mode().IsRegular() || fi.Size() > maxCountedBlob {
		return 0
	}
	f, err := os.Open(name)
	if err != nil {
		return 0
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxCountedBlob))
	if err != nil {
		return 0
	}
	return countLines(data)
}

var hunkHeader = regexp.MustCompile(`^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$`)

// rawLine is one line of a hunk exactly as git printed it.
type rawLine struct {
	// kind is ' ', '-' or '+'.
	kind byte
	// old and new number the line on each side; 0 on a side it is not on.
	old, new int
	// text is the line without its kind and newline, byte for byte.
	text  string
	noEOL bool
}

type rawHunk struct {
	oldStart, oldLines, newStart, newLines int
	section                                string
	lines                                  []rawLine
}

// rawDiff is one file's diff as git printed it: what FileDiff shows, before
// lines are cleaned up and cut short for display.
type rawDiff struct {
	status string
	binary bool
	// version is the pair of object ids on the index line, "old..new".
	version string
	// mode is the mode of a created or deleted file.
	mode string
	// gitlink is set when the path is a submodule, whose one line, as git
	// prints it, names the commit recorded on each side.
	gitlink bool
	hunks   []rawHunk
}

// parseRawDiff reads the unified diff of a single file. Only the first file
// in the input is considered.
func parseRawDiff(data []byte) *rawDiff {
	d := &rawDiff{status: KindModified}
	lines := strings.Split(string(data), "\n")
	if n := len(lines); n > 0 && lines[n-1] == "" {
		lines = lines[:n-1]
	}

	i := 0
	seenFile := false
header:
	for ; i < len(lines); i++ {
		l := lines[i]
		switch {
		case strings.HasPrefix(l, "@@ "):
			break header
		case strings.HasPrefix(l, "diff --git "):
			if seenFile {
				return d
			}
			seenFile = true
		case strings.HasPrefix(l, "new file mode "):
			d.status, d.mode = KindAdded, strings.TrimPrefix(l, "new file mode ")
		case strings.HasPrefix(l, "deleted file mode "):
			d.status, d.mode = KindDeleted, strings.TrimPrefix(l, "deleted file mode ")
		case strings.HasPrefix(l, "index "):
			var mode string
			d.version, mode, _ = strings.Cut(strings.TrimPrefix(l, "index "), " ")
			d.gitlink = d.gitlink || mode == gitlinkMode
		case strings.HasPrefix(l, "rename from "):
			d.status = KindRenamed
		case strings.HasPrefix(l, "copy from "):
			d.status = KindCopied
		case strings.HasPrefix(l, "Binary files "), l == "GIT binary patch":
			d.binary = true
		}
	}
	d.gitlink = d.gitlink || d.mode == gitlinkMode

	for i < len(lines) {
		m := hunkHeader.FindStringSubmatch(lines[i])
		if m == nil {
			if strings.HasPrefix(lines[i], "diff --git ") {
				break
			}
			i++
			continue
		}
		i++
		h := rawHunk{oldLines: 1, newLines: 1, section: m[5]}
		h.oldStart, _ = strconv.Atoi(m[1])
		h.newStart, _ = strconv.Atoi(m[3])
		if m[2] != "" {
			h.oldLines, _ = strconv.Atoi(m[2])
		}
		if m[4] != "" {
			h.newLines, _ = strconv.Atoi(m[4])
		}
		oldNo, newNo := h.oldStart, h.newStart
		remOld, remNew := h.oldLines, h.newLines

		// Lines are consumed by count, not by prefix, so file content that
		// looks like a diff header cannot end the hunk early.
		for i < len(lines) && (remOld > 0 || remNew > 0) {
			l := lines[i]
			kind, text := byte(' '), ""
			if len(l) > 0 {
				kind, text = l[0], l[1:]
			}
			i++
			switch kind {
			case '\\':
				if n := len(h.lines); n > 0 {
					h.lines[n-1].noEOL = true
				}
			case '+':
				h.lines = append(h.lines, rawLine{kind: '+', new: newNo, text: text})
				newNo++
				remNew--
			case '-':
				h.lines = append(h.lines, rawLine{kind: '-', old: oldNo, text: text})
				oldNo++
				remOld--
			default:
				h.lines = append(h.lines, rawLine{kind: ' ', old: oldNo, new: newNo, text: text})
				oldNo++
				newNo++
				remOld--
				remNew--
			}
		}
		if i < len(lines) && strings.HasPrefix(lines[i], "\\") {
			if n := len(h.lines); n > 0 {
				h.lines[n-1].noEOL = true
			}
			i++
		}
		if len(h.lines) > 0 {
			d.hunks = append(d.hunks, h)
		}
	}
	return d
}

// parseDiff reads the unified diff of a single file for display. Only the
// first file in the input is considered.
func parseDiff(data []byte) *FileDiff {
	raw := parseRawDiff(data)
	d := &FileDiff{Status: raw.status, Binary: raw.binary, Version: raw.version, Hunks: []DiffHunk{}}
	if raw.gitlink {
		old, new, _ := strings.Cut(raw.version, "..")
		d.Submodule = &SubmoduleDiff{Old: objectID(old), New: objectID(new), Commits: []SubmoduleCommit{}}
		return d
	}
	total := 0
	for _, rh := range raw.hunks {
		h := DiffHunk{
			OldStart: rh.oldStart,
			OldLines: rh.oldLines,
			NewStart: rh.newStart,
			NewLines: rh.newLines,
			Section:  rh.section,
			Lines:    []DiffLine{},
		}
		for _, l := range rh.lines {
			if total >= maxDiffLines {
				d.Truncated = true
				break
			}
			total++
			line := DiffLine{Text: cleanLine(l.text), NoEOL: l.noEOL}
			switch l.kind {
			case '+':
				line.Kind, line.New = LineAdded, l.new
				d.Additions++
			case '-':
				line.Kind, line.Old = LineDeleted, l.old
				d.Deletions++
			default:
				line.Kind, line.Old, line.New = LineContext, l.old, l.new
			}
			h.Lines = append(h.Lines, line)
		}
		if len(h.Lines) > 0 {
			d.Hunks = append(d.Hunks, h)
		}
		if d.Truncated {
			break
		}
	}
	return d
}

// cleanLine drops a trailing carriage return and bounds very long lines.
func cleanLine(s string) string {
	s = strings.TrimSuffix(s, "\r")
	if len(s) <= maxLineBytes {
		return s
	}
	cut := maxLineBytes
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut] + " …"
}
