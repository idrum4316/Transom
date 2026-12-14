//go:build unix

package git

import (
	"os/exec"
	"syscall"
)

// detach puts git in its own session. Without a controlling terminal, ssh and
// gpg fail fast instead of prompting on the terminal the server was started
// from, where nobody is watching. Killing the group also takes down helpers
// such as ssh when a command is cancelled.
func detach(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
}
