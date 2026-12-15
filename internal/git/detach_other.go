//go:build !unix

package git

import "os/exec"

func detach(cmd *exec.Cmd) (waited func()) { return func() {} }
