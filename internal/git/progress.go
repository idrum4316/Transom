package git

import (
	"bytes"
	"context"
	"io"
	"regexp"
	"strconv"
	"strings"
)

// Progress receives git's progress reports as an operation runs, one line
// at a time, such as "Receiving objects:  45% (450/1000), 1.20 MiB | 2.00 MiB/s".
// It is called from the goroutine copying git's output, so it must not block.
type Progress func(line string)

type progressKey struct{}

// WithProgress returns a context under which network operations (Fetch,
// Pull and Push) ask git for progress reports and hand them to fn. The
// reports are kept out of the operation's output and error messages.
func WithProgress(ctx context.Context, fn Progress) context.Context {
	return context.WithValue(ctx, progressKey{}, fn)
}

func progressFrom(ctx context.Context) Progress {
	fn, _ := ctx.Value(progressKey{}).(Progress)
	return fn
}

// network runs a mutating command that talks to a remote. When the context
// carries a Progress, git is asked for progress reports, which go to it.
func (r *Repo) network(ctx context.Context, args ...string) (string, error) {
	o := cmdOpts{}
	if fn := progressFrom(ctx); fn != nil {
		o.progress = fn
		args = append([]string{args[0], "--progress"}, args[1:]...)
	}
	return r.writeOpts(ctx, o, args...)
}

// Lines git prints only when asked for progress. They are matched by shape
// rather than by wording, since mutating commands run in the user's locale:
// a meter's last frame ("Receiving objects: 100% (5/5), done.", or without
// a percentage when the total is unknown) and pack-objects' summary
// ("Total 3 (delta 2), reused 0 (delta 0), ..."). Each may come from the
// remote, prefixed "remote: ".
var progressLine = []*regexp.Regexp{
	regexp.MustCompile(`^(remote: )?[^:]+: +\d+% \(\d+/\d+\).*, [^,]+\.$`),
	regexp.MustCompile(`^(remote: )?[^:]+: \d+, [^,]+\.$`),
	regexp.MustCompile(`^(remote: )?\S+ \d+ \(\S+ \d+\), `),
	regexp.MustCompile(`^(remote: )?Delta compression using up to \d+ threads?$`),
}

var percentRE = regexp.MustCompile(`(\d{1,3})% \(`)

// ProgressPercent returns the percentage in a progress line, if it has one.
func ProgressPercent(line string) (int, bool) {
	m := percentRE.FindStringSubmatch(line)
	if m == nil {
		return 0, false
	}
	n, err := strconv.Atoi(m[1])
	if err != nil || n > 100 {
		return 0, false
	}
	return n, true
}

// progressWriter sits between git's stderr and the buffer that collects it.
// Every line goes to report; only those that are not progress reach out.
// A meter redraws itself by ending each frame with a carriage return, and
// ends its last frame with a newline.
type progressWriter struct {
	report Progress
	out    io.Writer
	// partial holds the start of a line not yet terminated.
	partial []byte
	// inMeter is set after a frame ended by a carriage return, so the line
	// that ends with the next newline is the meter's last frame.
	inMeter bool
}

func (w *progressWriter) Write(p []byte) (int, error) {
	n := len(p)
	for len(p) > 0 {
		i := bytes.IndexAny(p, "\r\n")
		if i < 0 {
			w.partial = append(w.partial, p...)
			break
		}
		seg := append(w.partial, p[:i]...)
		w.partial = w.partial[:0]
		w.segment(seg, p[i])
		p = p[i+1:]
	}
	return n, nil
}

func (w *progressWriter) segment(seg []byte, end byte) {
	// The remote pads its lines with spaces to clear what a terminal shows.
	line := strings.TrimRight(string(seg), " \t")
	if line != "" && line != "remote:" {
		w.report(line)
	}
	if end == '\r' {
		w.inMeter = true
		return
	}
	last := w.inMeter
	w.inMeter = false
	if last || isProgressLine(line) {
		return
	}
	w.out.Write(append([]byte(line), '\n'))
}

// Close passes on what is left of an unterminated last line.
func (w *progressWriter) Close() {
	if len(w.partial) > 0 {
		w.segment(w.partial, '\n')
		w.partial = nil
	}
}

func isProgressLine(line string) bool {
	for _, re := range progressLine {
		if re.MatchString(line) {
			return true
		}
	}
	return false
}
