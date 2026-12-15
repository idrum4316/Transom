package server

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"sync"
	"time"

	"transom/internal/git"
)

const (
	// feedInterval is the shortest time between two looks at a repository.
	feedInterval = 2 * time.Second
	// feedSlowdown spaces looks at a repository where git status is slow to
	// this many times as long as status took, so a large work tree is not
	// kept busy answering it.
	feedSlowdown = 4
	// feedKeepAlive is how often an idle event stream sends a comment, so
	// proxies do not take it for dead.
	feedKeepAlive = 25 * time.Second
)

// feed watches repositories for changes on behalf of the browsers that
// follow them at GET /api/repos/{repo}/events. Each repository has at most
// one watcher, shared by every tab following it, and only while one is: it
// runs git status, and announces a Change when the hashes it reports move.
type feed struct {
	mu       sync.Mutex
	watchers map[string]*watcher // by work tree path
	interval time.Duration
}

func newFeed() *feed {
	return &feed{watchers: map[string]*watcher{}, interval: feedInterval}
}

type watcher struct {
	repo *git.Repo
	// subs each hold at most the latest change not yet sent.
	subs map[chan Change]struct{}
	// last is the most recent change seen; zero until the first look.
	last Change
	// poke asks for a look now rather than at the next interval.
	poke chan struct{}
	stop context.CancelFunc
}

// subscribe follows repo. The channel receives the current hashes as soon
// as they are known, then each change; unsubscribe must be called when done.
func (f *feed) subscribe(repo *git.Repo) (<-chan Change, func()) {
	ch := make(chan Change, 1)
	f.mu.Lock()
	w := f.watchers[repo.Path]
	if w == nil {
		ctx, cancel := context.WithCancel(context.Background())
		w = &watcher{repo: repo, subs: map[chan Change]struct{}{}, poke: make(chan struct{}, 1), stop: cancel}
		f.watchers[repo.Path] = w
		go f.watch(ctx, w)
	} else if w.last != (Change{}) {
		ch <- w.last
	}
	w.subs[ch] = struct{}{}
	f.mu.Unlock()

	var once sync.Once
	return ch, func() {
		once.Do(func() {
			f.mu.Lock()
			defer f.mu.Unlock()
			delete(w.subs, ch)
			if len(w.subs) == 0 && f.watchers[repo.Path] == w {
				delete(f.watchers, repo.Path)
				w.stop()
			}
		})
	}
}

// poke makes repo's watcher, if it has one, look again straight away. It is
// called after the server changes a repository, so that other tabs hear of
// it without waiting for the next interval.
func (f *feed) poke(repo *git.Repo) {
	f.mu.Lock()
	w := f.watchers[repo.Path]
	f.mu.Unlock()
	if w == nil {
		return
	}
	select {
	case w.poke <- struct{}{}:
	default:
	}
}

func (f *feed) watch(ctx context.Context, w *watcher) {
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		case <-w.poke:
			// The Reset below discards the pending tick, if any.
		}

		start := time.Now()
		lookCtx, cancel := context.WithTimeout(ctx, readTimeout)
		st, err := w.repo.Status(lookCtx)
		cancel()
		took := time.Since(start)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			log.Printf("watching %s: %v", w.repo.Path, err)
		} else {
			f.publish(w, Change{RefsHash: st.RefsHash, WorktreeHash: st.WorktreeHash})
		}
		timer.Reset(max(f.interval, feedSlowdown*took))
	}
}

// publish hands c to every subscriber if it differs from the last change.
func (f *feed) publish(w *watcher, c Change) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if c == w.last {
		return
	}
	w.last = c
	for ch := range w.subs {
		// Replace a change the subscriber has not taken yet: only the
		// latest matters.
		select {
		case <-ch:
		default:
		}
		ch <- c
	}
}

// handleEvents streams a repository's Changes as server-sent events: one
// with the current hashes, then one each time they move.
func (s *server) handleEvents(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), readTimeout)
	repo, err := s.opts.Registry.Get(ctx, r.PathValue("repo"))
	cancel()
	if err != nil {
		s.error(w, r, err)
		return
	}

	rc := http.NewResponseController(w)
	// The stream outlives any write timeout the server was given.
	_ = rc.SetWriteDeadline(time.Time{})
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	// Tell the browser how long to wait before reconnecting, and send the
	// headers now so it knows the stream is open.
	fmt.Fprint(w, "retry: 3000\n\n")
	if err := rc.Flush(); err != nil {
		return
	}

	changes, unsubscribe := s.feed.subscribe(repo)
	defer unsubscribe()
	keepAlive := time.NewTicker(feedKeepAlive)
	defer keepAlive.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-keepAlive.C:
			fmt.Fprint(w, ": keep-alive\n\n")
		case c := <-changes:
			data, _ := json.Marshal(c)
			fmt.Fprintf(w, "data: %s\n\n", data)
		}
		if err := rc.Flush(); err != nil {
			return
		}
	}
}
