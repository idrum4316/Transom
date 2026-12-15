//go:build unix

package git

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A group that ignores SIGTERM is killed once killGrace has passed.
func TestCancelKillsGroupIgnoringTerm(t *testing.T) {
	pidFile := filepath.Join(t.TempDir(), "pid")
	cctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	// The ignored SIGTERM is inherited by sleep, which outlives sh's wait
	// unless the whole group is killed.
	cmd := exec.CommandContext(cctx, "sh", "-c", `trap '' TERM; sleep 60 & echo $! > "$1"; wait`, "sh", pidFile)
	waited := detach(cmd)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}

	var pid string
	for deadline := time.Now().Add(5 * time.Second); pid == ""; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("sleep never started")
		}
		b, _ := os.ReadFile(pidFile)
		pid = strings.TrimSpace(string(b))
	}

	start := time.Now()
	cancel()
	// No WaitDelay: Wait returns only once the group's leader is dead.
	done := make(chan struct{})
	go func() {
		cmd.Wait()
		waited()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("the group survived SIGTERM and the SIGKILL that should follow")
	}
	if d := time.Since(start); d < killGrace/2 {
		t.Errorf("exited after %v, before SIGKILL was due: SIGTERM was not ignored", d)
	}
	if _, err := os.Stat("/proc/self/stat"); err == nil {
		for deadline := time.Now().Add(3 * time.Second); alive(pid); time.Sleep(20 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatal("sleep outlived the killed group")
			}
		}
	}
}
