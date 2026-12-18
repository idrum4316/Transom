// Package git wraps the git command line. Every operation shells out to the
// git binary on PATH, so behaviour (config, hooks, credentials) matches what
// the user gets in their terminal.
package git

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Error is returned when git exits with an unexpected status.
type Error struct {
	Args     []string
	ExitCode int
	Stderr   string
	// Code classifies a failure a client may want to handle specially,
	// such as CodePushRejected; it is empty for everything else.
	Code string
}

// Values of Error.Code. They are part of the API: the web client receives
// them as the code of an error response.
const (
	// CodePushRejected: the remote branch has commits the local one lacks,
	// so a push without force was refused. Pulling first would help.
	CodePushRejected = "push-rejected"
	// CodeBranchNotMerged: deleting a branch without force was refused
	// because its commits are not merged into its upstream, or into HEAD
	// when it has none.
	CodeBranchNotMerged = "branch-not-merged"
)

func (e *Error) Error() string {
	if msg := strings.TrimSpace(e.Stderr); msg != "" {
		return msg
	}
	return fmt.Sprintf("git %s failed (exit status %d)", strings.Join(e.Args, " "), e.ExitCode)
}

// ErrInvalid marks errors caused by bad input rather than by git itself.
var ErrInvalid = errors.New("invalid argument")

func invalidf(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalid, fmt.Sprintf(format, args...))
}

// Invalid returns an ErrInvalid carrying msg, for callers validating input
// before it reaches git.
func Invalid(msg string) error { return invalidf("%s", msg) }

// Repo is a git work tree on disk.
type Repo struct {
	// Path is the absolute path of the work tree root.
	Path string

	gitDir    string
	commonDir string

	// writeLock serialises mutating commands so two requests never fight
	// over index.lock. It is a channel rather than a mutex so that a command
	// waiting for its turn can be cancelled.
	writeLock chan struct{}

	emptyTreeOnce sync.Once
	emptyTree     string
}

// Open resolves path to the work tree that contains it.
func Open(ctx context.Context, path string) (*Repo, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	if fi, err := os.Stat(abs); err != nil {
		return nil, fmt.Errorf("%s: no such directory", abs)
	} else if !fi.IsDir() {
		return nil, fmt.Errorf("%s: not a directory", abs)
	}
	out, _, err := run(ctx, abs, cmdOpts{}, "rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-common-dir")
	if err != nil {
		var ge *Error
		if errors.As(err, &ge) {
			return nil, fmt.Errorf("%s: not a git work tree", abs)
		}
		return nil, err
	}
	lines := strings.Split(strings.TrimRight(string(out), "\n"), "\n")
	if len(lines) != 3 {
		return nil, fmt.Errorf("%s: unexpected rev-parse output", abs)
	}
	common := lines[2]
	if !filepath.IsAbs(common) {
		common = filepath.Join(abs, common)
	}
	return &Repo{
		Path:      lines[0],
		gitDir:    lines[1],
		commonDir: filepath.Clean(common),
		writeLock: make(chan struct{}, 1),
	}, nil
}

// Name is the directory name of the work tree.
func (r *Repo) Name() string { return filepath.Base(r.Path) }

type cmdOpts struct {
	stdin io.Reader
	// mutating commands may take locks and run hooks; they keep the user's
	// locale and are serialised per repository.
	mutating bool
	// okExit lists non-zero exit codes that still count as success.
	okExit []int
	// literal makes git take every pathspec verbatim, so a user-supplied
	// path such as ":(top)*" names a file rather than a pattern. It is set
	// only on commands that are handed such paths: git exports the setting
	// to the commands it runs itself, and some of those (stash, for one)
	// rely on pathspec magic.
	literal bool
	// maxOutput caps captured stdout; the command is stopped once reached.
	maxOutput int
	// partial returns whatever was printed, with errTruncated, when the
	// context ends before the command does.
	partial bool
	// progress receives every line git prints on stderr; progress reports
	// among them are left out of the stderr returned. The command must be
	// given --progress for there to be any.
	progress Progress
}

// capWriter keeps at most max bytes and reports when it overflowed.
type capWriter struct {
	buf      bytes.Buffer
	max      int
	overflow bool
	onFull   func()
}

func (w *capWriter) Write(p []byte) (int, error) {
	if w.max > 0 && w.buf.Len()+len(p) > w.max {
		if room := w.max - w.buf.Len(); room > 0 {
			w.buf.Write(p[:room])
		}
		if !w.overflow {
			w.overflow = true
			if w.onFull != nil {
				w.onFull()
			}
		}
		return len(p), nil
	}
	return w.buf.Write(p)
}

// errTruncated is returned alongside partial output when maxOutput was hit.
var errTruncated = errors.New("output truncated")

func gitEnv(mutating bool) []string {
	env := make([]string, 0, len(os.Environ())+8)
	for _, kv := range os.Environ() {
		// A repository inherited from the environment would silently
		// override the directory each command runs in.
		switch name, _, _ := strings.Cut(kv, "="); name {
		case "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX":
			continue
		}
		env = append(env, kv)
	}
	env = append(env,
		// Never block on a prompt nobody can answer.
		"GIT_TERMINAL_PROMPT=0",
		"GIT_EDITOR=true",
		"GIT_SEQUENCE_EDITOR=true",
		"GIT_MERGE_AUTOEDIT=no",
		"GIT_PAGER=cat",
	)
	if !mutating {
		// Stable, untranslated output for everything we parse. Mutating
		// commands keep the user's locale because hooks run under it.
		env = append(env, "LC_ALL=C")
	}
	return env
}

// command builds a git invocation with the options every call shares. The
// caller must call waited once the command's Wait (or Run) has returned.
func command(ctx context.Context, dir string, o cmdOpts, args []string) (cmd *exec.Cmd, waited func()) {
	full := []string{"-c", "core.quotepath=off", "-c", "color.ui=never"}
	if !o.mutating {
		full = append(full, "--no-optional-locks")
	}
	if o.literal {
		full = append(full, "--literal-pathspecs")
	}
	cmd = exec.CommandContext(ctx, "git", append(full, args...)...)
	cmd.Dir = dir
	cmd.Env = gitEnv(o.mutating)
	cmd.Stdin = o.stdin
	cmd.WaitDelay = 2 * time.Second
	return cmd, detach(cmd)
}

func run(ctx context.Context, dir string, o cmdOpts, args ...string) (stdout, stderr []byte, err error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	cmd, waited := command(ctx, dir, o, args)
	out := &capWriter{max: o.maxOutput, onFull: cancel}
	var errb bytes.Buffer
	cmd.Stdout = out
	cmd.Stderr = &errb
	var pw *progressWriter
	if o.progress != nil {
		pw = &progressWriter{report: o.progress, out: &errb}
		cmd.Stderr = pw
	}

	runErr := cmd.Run()
	waited()
	if pw != nil {
		pw.Close()
	}
	if out.overflow {
		return out.buf.Bytes(), errb.Bytes(), errTruncated
	}
	if runErr == nil {
		return out.buf.Bytes(), errb.Bytes(), nil
	}
	if ctxErr := ctx.Err(); ctxErr != nil {
		if o.partial {
			return out.buf.Bytes(), errb.Bytes(), errTruncated
		}
		if errors.Is(ctxErr, context.DeadlineExceeded) {
			return nil, nil, fmt.Errorf("git %s timed out", args[0])
		}
		return nil, nil, ctxErr
	}
	var ee *exec.ExitError
	if errors.As(runErr, &ee) {
		code := ee.ExitCode()
		for _, ok := range o.okExit {
			if code == ok {
				return out.buf.Bytes(), errb.Bytes(), nil
			}
		}
		msg := errb.String()
		if strings.TrimSpace(msg) == "" {
			msg = out.buf.String()
		}
		return out.buf.Bytes(), errb.Bytes(), &Error{Args: args, ExitCode: code, Stderr: msg}
	}
	return nil, nil, fmt.Errorf("running git: %w", runErr)
}

// maxRecord bounds one NUL-terminated record read by stream.
const maxRecord = 4 << 20

// stream runs a query and hands its NUL-separated records to fn one at a
// time, stopping git as soon as fn returns false. It suits searches over a
// long history that usually find what they need near the start.
func (r *Repo) stream(ctx context.Context, o cmdOpts, fn func(record string) bool, args ...string) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	cmd, waited := command(ctx, r.Path, o, args)
	var errb bytes.Buffer
	cmd.Stderr = &errb
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		waited()
		return fmt.Errorf("running git: %w", err)
	}

	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 64<<10), maxRecord)
	sc.Split(func(data []byte, atEOF bool) (int, []byte, error) {
		if i := bytes.IndexByte(data, 0); i >= 0 {
			return i + 1, data[:i], nil
		}
		if atEOF && len(data) > 0 {
			return len(data), data, nil
		}
		return 0, nil, nil
	})
	stopped := false
	for sc.Scan() {
		if !fn(sc.Text()) {
			stopped = true
			cancel()
			break
		}
	}
	waitErr := cmd.Wait()
	waited()
	if stopped {
		return nil
	}
	if err := sc.Err(); err != nil {
		return err
	}
	if waitErr != nil {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return ctxErr
		}
		var ee *exec.ExitError
		if errors.As(waitErr, &ee) {
			return &Error{Args: args, ExitCode: ee.ExitCode(), Stderr: errb.String()}
		}
		return fmt.Errorf("running git: %w", waitErr)
	}
	return nil
}

// read runs a query that does not modify the repository.
func (r *Repo) read(ctx context.Context, args ...string) ([]byte, error) {
	out, _, err := run(ctx, r.Path, cmdOpts{}, args...)
	return out, err
}

func (r *Repo) readOpts(ctx context.Context, o cmdOpts, args ...string) ([]byte, error) {
	out, _, err := run(ctx, r.Path, o, args...)
	return out, err
}

// write runs a mutating command and returns what git printed, for display.
func (r *Repo) write(ctx context.Context, stdin io.Reader, args ...string) (string, error) {
	return r.writeOpts(ctx, cmdOpts{stdin: stdin}, args...)
}

// writePaths is write for commands whose arguments include paths chosen by
// the user.
func (r *Repo) writePaths(ctx context.Context, args ...string) error {
	_, err := r.writeOpts(ctx, cmdOpts{literal: true}, args...)
	return err
}

func (r *Repo) writeOpts(ctx context.Context, o cmdOpts, args ...string) (string, error) {
	return r.writeIn(ctx, r.Path, o, args...)
}

// writeIn is writeOpts for a command run in dir rather than at the top of
// the work tree: in a submodule, whose changes this repository's status
// reports, so the two are serialised together.
func (r *Repo) writeIn(ctx context.Context, dir string, o cmdOpts, args ...string) (string, error) {
	select {
	case r.writeLock <- struct{}{}:
	case <-ctx.Done():
		return "", ctx.Err()
	}
	defer func() { <-r.writeLock }()
	o.mutating = true
	out, errb, err := run(ctx, dir, o, args...)
	if err != nil {
		return "", err
	}
	msg := strings.TrimSpace(string(out))
	if e := strings.TrimSpace(string(errb)); e != "" {
		if msg != "" {
			msg += "\n"
		}
		msg += e
	}
	return msg, nil
}

// hasHead reports whether HEAD points at a commit (false in a fresh repo).
func (r *Repo) hasHead(ctx context.Context) bool {
	_, err := r.read(ctx, "rev-parse", "--verify", "--quiet", "HEAD^{commit}")
	return err == nil
}

// emptyTreeHash is the id of the empty tree in this repository's hash format.
func (r *Repo) emptyTreeHash(ctx context.Context) string {
	r.emptyTreeOnce.Do(func() {
		out, _, err := run(ctx, r.Path, cmdOpts{stdin: strings.NewReader("")}, "hash-object", "-t", "tree", "--stdin")
		if err == nil {
			r.emptyTree = strings.TrimSpace(string(out))
		}
		if r.emptyTree == "" {
			r.emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
		}
	})
	return r.emptyTree
}

// checkRev rejects anything git could mistake for an option.
func checkRev(rev string) error {
	if rev == "" {
		return invalidf("missing revision")
	}
	if strings.HasPrefix(rev, "-") || strings.ContainsAny(rev, " \t\n\r\x00") {
		return invalidf("bad revision %q", rev)
	}
	return nil
}

// checkPath accepts only clean paths relative to the work tree.
func checkPath(p string) error {
	if p == "" {
		return invalidf("missing path")
	}
	if strings.ContainsRune(p, 0) || filepath.IsAbs(p) {
		return invalidf("bad path %q", p)
	}
	clean := filepath.ToSlash(filepath.Clean(p))
	if clean == ".." || strings.HasPrefix(clean, "../") {
		return invalidf("path %q is outside the repository", p)
	}
	return nil
}

func checkPaths(paths []string) error {
	if len(paths) == 0 {
		return invalidf("no paths given")
	}
	for _, p := range paths {
		if err := checkPath(p); err != nil {
			return err
		}
	}
	return nil
}
