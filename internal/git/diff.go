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
}

// DiffRequest selects which diff to produce. With Commit set, the commit is
// compared against its first parent. Otherwise Scope picks the working copy
// comparison: "staged" (HEAD to index) or "unstaged" (index to work tree).
type DiffRequest struct {
	Commit           string
	Scope            string
	Path             string
	OldPath          string
	IgnoreWhitespace bool
	// Context is the number of context lines; negative means the whole file.
	Context int
}

// Diff produces the diff of one file.
func (r *Repo) Diff(ctx context.Context, req DiffRequest) (*FileDiff, error) {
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
	args := []string{"diff", "--no-color", "--no-ext-diff", "-M", "-U" + strconv.Itoa(lines)}
	if req.IgnoreWhitespace {
		args = append(args, "-w")
	}
	opts := cmdOpts{maxOutput: maxDiffBytes, literal: true}
	paths := []string{"--", req.Path}
	if req.OldPath != "" && req.OldPath != req.Path {
		paths = append(paths, req.OldPath)
	}

	// newBlob names the object holding the new side, for counting lines.
	var newBlob, newFile string
	switch {
	case req.Commit != "":
		if err := checkRev(req.Commit); err != nil {
			return nil, err
		}
		parents, err := r.parents(ctx, req.Commit)
		if err != nil {
			return nil, err
		}
		base := r.emptyTreeHash(ctx)
		if len(parents) > 0 {
			base = parents[0]
		}
		args = append(args, base, req.Commit)
		newBlob = req.Commit + ":" + req.Path
	case req.Scope == "staged":
		args = append(args, "--cached")
		newBlob = ":" + req.Path
	case req.Scope == "unstaged":
		newFile = filepath.Join(r.Path, filepath.FromSlash(req.Path))
		staged, conflicted, err := r.indexState(ctx, req.Path)
		if err != nil {
			return nil, err
		}
		switch {
		case conflicted:
			// A plain diff of an unmerged path is a combined diff; show
			// the work tree against HEAD instead, conflict markers and all.
			args = append(args, "HEAD")
		case !staged:
			args = append(args, "--no-index")
			paths = []string{"--", os.DevNull, req.Path}
			opts.okExit = []int{1}
		}
	default:
		return nil, invalidf("diff needs a commit or a scope")
	}

	out, err := r.readOpts(ctx, opts, append(args, paths...)...)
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

	if !d.Binary && d.Status != KindDeleted && len(d.Hunks) > 0 {
		switch {
		case newFile != "":
			d.NewTotal = countFileLines(newFile)
		case newBlob != "":
			d.NewTotal = r.countBlobLines(ctx, newBlob)
		}
	}
	return d, nil
}

// indexState reports whether path is in the index and whether it is unmerged.
func (r *Repo) indexState(ctx context.Context, path string) (staged, conflicted bool, err error) {
	out, err := r.readOpts(ctx, cmdOpts{literal: true}, "ls-files", "--stage", "-z", "--", path)
	if err != nil {
		return false, false, err
	}
	for _, entry := range strings.Split(string(out), "\x00") {
		// <mode> <object> <stage>\t<path>
		meta, _, ok := strings.Cut(entry, "\t")
		if !ok {
			continue
		}
		staged = true
		if fields := strings.Fields(meta); len(fields) == 3 && fields[2] != "0" {
			conflicted = true
		}
	}
	return staged, conflicted, nil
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

// parseDiff reads the unified diff of a single file. Only the first file in
// the input is considered.
func parseDiff(data []byte) *FileDiff {
	d := &FileDiff{Status: KindModified, Hunks: []DiffHunk{}}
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
		case strings.HasPrefix(l, "new file mode"):
			d.Status = KindAdded
		case strings.HasPrefix(l, "deleted file mode"):
			d.Status = KindDeleted
		case strings.HasPrefix(l, "rename from "):
			d.Status = KindRenamed
		case strings.HasPrefix(l, "copy from "):
			d.Status = KindCopied
		case strings.HasPrefix(l, "Binary files "), l == "GIT binary patch":
			d.Binary = true
		}
	}

	total := 0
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
		h := DiffHunk{OldLines: 1, NewLines: 1, Section: m[5], Lines: []DiffLine{}}
		h.OldStart, _ = strconv.Atoi(m[1])
		h.NewStart, _ = strconv.Atoi(m[3])
		if m[2] != "" {
			h.OldLines, _ = strconv.Atoi(m[2])
		}
		if m[4] != "" {
			h.NewLines, _ = strconv.Atoi(m[4])
		}
		oldNo, newNo := h.OldStart, h.NewStart
		remOld, remNew := h.OldLines, h.NewLines

		// Lines are consumed by count, not by prefix, so file content that
		// looks like a diff header cannot end the hunk early.
		for i < len(lines) && (remOld > 0 || remNew > 0) {
			l := lines[i]
			kind, text := byte(' '), ""
			if len(l) > 0 {
				kind, text = l[0], l[1:]
			}
			i++
			if kind == '\\' {
				if n := len(h.Lines); n > 0 {
					h.Lines[n-1].NoEOL = true
				}
				continue
			}
			if total >= maxDiffLines {
				d.Truncated = true
				// Keep consuming so the counts stay right, but drop text.
				switch kind {
				case '+':
					remNew--
				case '-':
					remOld--
				default:
					remOld--
					remNew--
				}
				continue
			}
			total++
			text = cleanLine(text)
			switch kind {
			case '+':
				h.Lines = append(h.Lines, DiffLine{Kind: LineAdded, New: newNo, Text: text})
				newNo++
				remNew--
				d.Additions++
			case '-':
				h.Lines = append(h.Lines, DiffLine{Kind: LineDeleted, Old: oldNo, Text: text})
				oldNo++
				remOld--
				d.Deletions++
			default:
				h.Lines = append(h.Lines, DiffLine{Kind: LineContext, Old: oldNo, New: newNo, Text: text})
				oldNo++
				newNo++
				remOld--
				remNew--
			}
		}
		if i < len(lines) && strings.HasPrefix(lines[i], "\\") {
			if n := len(h.Lines); n > 0 {
				h.Lines[n-1].NoEOL = true
			}
			i++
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
