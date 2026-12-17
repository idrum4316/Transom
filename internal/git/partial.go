package git

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"slices"
	"strings"
)

// Staging part of a file: the user picks hunks or single lines out of the
// diff shown to them, and only those changes move into (or out of) the
// index, the way `git add -p` and `git reset -p` do it, or are thrown out of
// the work tree, the way `git checkout -p` does it.

// ErrStale is returned when lines were picked from a diff that no longer
// matches the file, so their numbers may name other lines now.
var ErrStale = errors.New("the file has changed since its diff was loaded; look it over and try again")

// Lines names changed lines of a file's diff by their numbers, the way
// DiffLine numbers them.
type Lines struct {
	// Old holds the old-side numbers of deleted lines.
	Old []int
	// New holds the new-side numbers of added lines.
	New []int
}

// StageLines stages the changes sel picks out of path's unstaged diff and
// leaves its other changes in the work tree. version is the Version of the
// diff the lines were picked from; if the diff has changed since, nothing
// is staged and ErrStale is returned.
func (r *Repo) StageLines(ctx context.Context, path, version string, sel Lines) error {
	return r.applyLines(ctx, DiffRequest{Scope: "unstaged", Path: path}, version, sel, stageLines)
}

// UnstageLines takes the changes sel picks out of path's staged diff back
// out of the index, leaving them in the work tree. oldPath is the path the
// file was renamed from, if it was. version is as for StageLines.
func (r *Repo) UnstageLines(ctx context.Context, path, oldPath, version string, sel Lines) error {
	return r.applyLines(ctx, DiffRequest{Scope: "staged", Path: path, OldPath: oldPath}, version, sel, unstageLines)
}

// DiscardLines throws away the changes sel picks out of path's unstaged
// diff: those lines of the work tree go back to what the index holds, and
// the index is left as it is. Discarding every line of a new file, untracked
// or added with `git add -N`, deletes it, and with it the empty index entry
// git add -N made. version is as for StageLines.
func (r *Repo) DiscardLines(ctx context.Context, path, version string, sel Lines) error {
	return r.applyLines(ctx, DiffRequest{Scope: "unstaged", Path: path}, version, sel, discardLines)
}

// lineOp is what applyLines does with the lines picked.
type lineOp int

const (
	stageLines lineOp = iota
	unstageLines
	discardLines
)

func (op lineOp) verb() string {
	return [...]string{"stage", "unstage", "discard"}[op]
}

// errSubmoduleLines refuses to take lines of a submodule's diff, which
// has one line per side naming its commit, not lines of a file.
func errSubmoduleLines(path string, op lineOp) error {
	return invalidf("%s is a submodule, which has no lines to %s: it changes as a whole", path, op.verb())
}

func (r *Repo) applyLines(ctx context.Context, req DiffRequest, version string, sel Lines, op lineOp) error {
	if version == "" {
		return invalidf("missing version")
	}
	if len(sel.Old) == 0 && len(sel.New) == 0 {
		return invalidf("no lines chosen")
	}
	c, err := r.diffCommand(ctx, req)
	if err != nil {
		return err
	}
	if c.nested {
		return errNested(req.Path, "it has no lines to "+op.verb())
	}
	if c.conflicted {
		if op == discardLines {
			return invalidf("%s has conflicts; resolve them before discarding parts of it", req.Path)
		}
		return invalidf("%s has conflicts; resolve them, then stage the whole file", req.Path)
	}
	out, err := r.readOpts(ctx, c.opts, c.args...)
	if errors.Is(err, errTruncated) {
		return invalidf("this diff is too large to %s in parts", op.verb())
	}
	if err != nil {
		return err
	}
	d := parseRawDiff(out)
	if d.version != version {
		return ErrStale
	}
	if d.gitlink {
		return errSubmoduleLines(req.Path, op)
	}
	if d.binary {
		return invalidf("a binary file has no lines to %s: it changes as a whole", op.verb())
	}
	// Discarding is unstaging from the work tree instead of the index: both
	// take the picked changes back off the diff's new side.
	patch, reverse, err := partialPatch(d, req.Path, sel, op != stageLines)
	if err != nil {
		return err
	}
	args := []string{"apply", "--whitespace=nowarn"}
	if op != discardLines {
		args = append(args, "--cached")
	}
	if reverse {
		args = append(args, "--reverse")
	}
	if _, err := r.writeOpts(ctx, cmdOpts{stdin: strings.NewReader(patch)}, args...); err != nil {
		return err
	}
	// A file added with `git add -N` is in the index with no content, so its
	// unstaged diff shows it new. Once every line is discarded and the file
	// is gone, its entry goes too: left behind, it would show the file as a
	// tracked one that was deleted.
	if op == discardLines && d.status == KindAdded && !c.untracked {
		if _, err := os.Lstat(c.newFile); errors.Is(err, fs.ErrNotExist) {
			return r.writePaths(ctx, "rm", "--cached", "--quiet", "--", req.Path)
		}
	}
	return nil
}

// partialPatch writes a patch for path that makes only the changes of d
// that sel picks out.
//
// Applied forwards, it takes d's old side to the old side plus the picked
// changes: staging them, when d runs from the index to the work tree. With
// reverse it is meant for `git apply --reverse`, which takes d's new side to
// the new side less the picked changes: unstaging them, when d runs from
// HEAD to the index, or discarding them, when d runs from the index to the
// work tree. Either way, the side being matched against the file is left as
// it is, and the patch only decides what the other side holds.
//
// applyReverse says whether the patch returned is to be applied with
// --reverse. It is reverse, except for a patch that brings back a deleted
// file: git apply --reverse gives the file it recreates mode 100644, whatever
// the patch's deleted file mode says, so that patch is written to create the
// file applied forwards, in its own mode.
func partialPatch(d *rawDiff, path string, sel Lines, reverse bool) (patch string, applyReverse bool, err error) {
	forwards := reverse && d.status == KindDeleted
	oldPicked := make(map[int]bool, len(sel.Old))
	for _, n := range sel.Old {
		oldPicked[n] = true
	}
	newPicked := make(map[int]bool, len(sel.New))
	for _, n := range sel.New {
		newPicked[n] = true
	}

	var body strings.Builder
	found, complete := 0, true
	// delta is how much longer the computed side has grown than the
	// matched one in the hunks so far, which moves where later hunks start.
	delta := 0
	for _, h := range d.hunks {
		var out []rawLine
		changes := false
		for _, l := range h.lines {
			switch {
			case l.kind == '-' && oldPicked[l.old], l.kind == '+' && newPicked[l.new]:
				found++
				changes = true
				out = append(out, l)
			case l.kind == ' ':
				out = append(out, l)
			default:
				complete = false
				// A change left out stays as it is on the matched side: a
				// line there is context, one missing there is dropped.
				if (l.kind == '-') != reverse {
					l.kind = ' '
					out = append(out, l)
				}
			}
		}
		if !changes {
			continue
		}
		out = fixEndings(out, reverse)

		oldCount, newCount := 0, 0
		for _, l := range out {
			if l.kind != '+' {
				oldCount++
			}
			if l.kind != '-' {
				newCount++
			}
		}
		// The matched side's range is the hunk's own; the other side starts
		// where it lands after the hunks before this one.
		oldStart, newStart := h.oldStart, h.newStart
		if reverse {
			oldStart = startAfter(h.newStart, h.newLines, delta, oldCount)
			delta += oldCount - newCount
		} else {
			newStart = startAfter(h.oldStart, h.oldLines, delta, newCount)
			delta += newCount - oldCount
		}
		if forwards {
			fmt.Fprintf(&body, "@@ -%d,%d +%d,%d @@\n", newStart, newCount, oldStart, oldCount)
		} else {
			fmt.Fprintf(&body, "@@ -%d,%d +%d,%d @@\n", oldStart, oldCount, newStart, newCount)
		}
		for _, l := range out {
			kind := l.kind
			if forwards {
				switch kind {
				case '-':
					kind = '+'
				case '+':
					kind = '-'
				}
			}
			body.WriteByte(kind)
			body.WriteString(l.text)
			body.WriteByte('\n')
			if l.noEOL {
				body.WriteString("\\ No newline at end of file\n")
			}
		}
	}
	if found != len(oldPicked)+len(newPicked) {
		return "", false, invalidf("some of the chosen lines are not changes in this diff")
	}

	// The patch edits the file in place, unless the file is created or
	// deleted on the matched side, or every change is taken so that the
	// file itself comes or goes: staging lines of an untracked file,
	// unstaging or discarding lines of a deleted one, all of a new or
	// deleted file. Putting back lines of a deleted file is always written
	// as a new file patch applied forwards (see forwards above), so a
	// deleted file patch is only ever made to stage a whole deletion.
	a, b := quotePath("a/", path), quotePath("b/", path)
	mode := d.mode
	if mode == "" {
		mode = "100644"
	}
	var head string
	switch {
	case forwards:
		head = fmt.Sprintf("diff --git %s %s\nnew file mode %s\n--- /dev/null\n+++ %s\n", a, b, mode, nameTab(b))
	case d.status == KindAdded && (complete || !reverse):
		head = fmt.Sprintf("diff --git %s %s\nnew file mode %s\n--- /dev/null\n+++ %s\n", a, b, mode, nameTab(b))
	case d.status == KindDeleted && complete:
		head = fmt.Sprintf("diff --git %s %s\ndeleted file mode %s\n--- %s\n+++ /dev/null\n", a, b, mode, nameTab(a))
	default:
		head = fmt.Sprintf("diff --git %s %s\n--- %s\n+++ %s\n", a, b, nameTab(a), nameTab(b))
	}
	return head + body.String(), reverse && !forwards, nil
}

// startAfter is where a hunk starts on the side being computed, given where
// it starts on the matched side, how many lines it has on each, and delta.
// A side with no lines names the line before the hunk, as diff does.
func startAfter(start, count, delta, newCount int) int {
	before := start - 1
	if count == 0 {
		before = start
	}
	if newCount == 0 {
		return before + delta
	}
	return before + delta + 1
}

// fixEndings mends lines left without a newline in the middle of a side.
// Only a file's last line can lack one, but a partial patch can put lines
// after it on the side it computes: when a deleted last line is kept and
// lines are added after it, or when a deleted last line is put back ahead of
// lines that stay. The line then needs its newline on that side only.
func fixEndings(lines []rawLine, reverse bool) []rawLine {
	// The computed side is new going forwards and old in reverse.
	computed := func(kind byte) bool {
		if reverse {
			return kind != '+'
		}
		return kind != '-'
	}
	for i := 0; i < len(lines); i++ {
		l := lines[i]
		if !l.noEOL || !computed(l.kind) || !slices.ContainsFunc(lines[i+1:], func(n rawLine) bool { return computed(n.kind) }) {
			continue
		}
		if l.kind != ' ' {
			lines[i].noEOL = false
			continue
		}
		// Context is on the matched side too, where it must stay as it is:
		// split it into that side's line, as it was, and this side's, with
		// a newline.
		matched, made := l, l
		made.noEOL = false
		matched.kind, made.kind = '-', '+'
		if reverse {
			matched.kind, made.kind = '+', '-'
		}
		pair := []rawLine{matched, made}
		if reverse {
			pair = []rawLine{made, matched}
		}
		lines = slices.Replace(lines, i, i+1, pair...)
		i++
	}
	return lines
}

// quotePath writes prefix+path the way git does in a patch header: in
// double quotes with C escapes when it holds a quote, a backslash or a
// control character, and as it is otherwise.
func quotePath(prefix, path string) string {
	name := prefix + path
	if !strings.ContainsFunc(name, func(r rune) bool { return r < 0x20 || r == 0x7f || r == '"' || r == '\\' }) {
		return name
	}
	var b strings.Builder
	b.WriteByte('"')
	for i := 0; i < len(name); i++ {
		switch c := name[i]; c {
		case '"', '\\':
			b.WriteByte('\\')
			b.WriteByte(c)
		case '\a':
			b.WriteString(`\a`)
		case '\b':
			b.WriteString(`\b`)
		case '\t':
			b.WriteString(`\t`)
		case '\n':
			b.WriteString(`\n`)
		case '\v':
			b.WriteString(`\v`)
		case '\f':
			b.WriteString(`\f`)
		case '\r':
			b.WriteString(`\r`)
		default:
			if c < 0x20 || c == 0x7f {
				fmt.Fprintf(&b, `\%03o`, c)
			} else {
				b.WriteByte(c)
			}
		}
	}
	b.WriteByte('"')
	return b.String()
}

// nameTab ends a name on a ---/+++ line with a tab when it holds a space, as
// git does, so that where the name ends is clear.
func nameTab(name string) string {
	if strings.Contains(name, " ") {
		return name + "\t"
	}
	return name
}
