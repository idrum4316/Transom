//go:build unix

package git

import (
	"os/exec"
	"sync"
	"syscall"
	"time"
)

// killGrace is how long a cancelled command's process group has to exit
// after SIGTERM before it is sent SIGKILL. It is shorter than the commands'
// WaitDelay, after which exec gives up on the leader alone.
const killGrace = time.Second

// detach puts git in its own session. Without a controlling terminal, ssh and
// gpg fail fast instead of prompting on the terminal the server was started
// from, where nobody is watching. Signalling the group also takes down
// helpers such as ssh when a command is cancelled.
//
// Cancelling sends SIGTERM first, which git handles by removing the lock
// files it holds, so a cancelled fetch does not leave a stale ref lock
// behind. Whatever is still running a moment later is killed.
//
// The caller must call the returned function once Wait has returned. It
// stops a pending SIGKILL: with the leader reaped, its pid (which names the
// group) is free to be reused once the rest of the group has gone too.
func detach(cmd *exec.Cmd) (waited func()) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	var (
		mu    sync.Mutex
		done  bool
		timer *time.Timer
	)
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		pgid := cmd.Process.Pid
		err := syscall.Kill(-pgid, syscall.SIGTERM)
		mu.Lock()
		defer mu.Unlock()
		if !done {
			timer = time.AfterFunc(killGrace, func() {
				mu.Lock()
				defer mu.Unlock()
				if !done {
					syscall.Kill(-pgid, syscall.SIGKILL)
				}
			})
		}
		return err
	}
	return func() {
		mu.Lock()
		defer mu.Unlock()
		done = true
		if timer != nil {
			timer.Stop()
		}
	}
}
