package main

import (
	"context"
	"errors"
	"io"
	"os/exec"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// The profile is static: paths enter through Seatbelt parameters, never as
// Scheme source. Remove system.sb's service exceptions after importing it.
const profile = `(version 1)
(deny default)
(import "system.sb")
(deny network* mach-lookup mach-register appleevent-send)
; Spawn attributes can change process groups without calling setpgid.
(deny syscall-unix (syscall-number SYS_setsid) (syscall-number SYS_setpgid) (syscall-number SYS_posix_spawn))
(allow process-fork)
(allow process-exec file-read* file-map-executable (subpath "/bin") (subpath "/usr/bin"))
(allow file-read* file-write* (subpath (param "WORK")))
(deny file-write* (require-not (subpath (param "WORK"))) (with no-log))
(allow file-write-data (literal "/dev/null"))`

func run(ctx context.Context, dir, command string, out io.Writer) (int, error) {
	queue, err := syscall.Kqueue()
	if err != nil {
		return 0, err
	}
	defer syscall.Close(queue)
	syscall.CloseOnExec(queue)
	cmd := exec.Command("/usr/bin/sandbox-exec", "-D", "WORK="+dir, "-p", profile, "/bin/bash", "--noprofile", "--norc", "-c", `ulimit -c 0 -f 65536 -n 256 || exit 125; eval "$1"`, "jouzu", command)
	cmd.Dir = dir
	cmd.Env = []string{"HOME=" + dir, "TMPDIR=" + dir, "PATH=/usr/bin:/bin", "LANG=C"}
	cmd.Stdout = out
	cmd.Stderr = out
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.WaitDelay = time.Second
	if err := cmd.Start(); err != nil {
		return 0, err
	}
	// Watch for exit before reaping the leader. Its PID cannot be reused
	// for an unrelated group until we have signalled its descendants.
	pid := cmd.Process.Pid
	var event syscall.Kevent_t
	syscall.SetKevent(&event, pid, syscall.EVFILT_PROC, syscall.EV_ADD|syscall.EV_ONESHOT)
	event.Fflags = syscall.NOTE_EXIT
	_, watchErr := syscall.Kevent(queue, []syscall.Kevent_t{event}, nil, nil)
	for watchErr == nil && ctx.Err() == nil {
		timeout := syscall.NsecToTimespec(int64(50 * time.Millisecond))
		var events [1]syscall.Kevent_t
		var n int
		n, watchErr = syscall.Kevent(queue, nil, events[:], &timeout)
		if watchErr == syscall.EINTR {
			watchErr = nil
			continue
		}
		if n > 0 {
			break
		}
	}
	killErr := syscall.Kill(-pid, syscall.SIGKILL)
	// Darwin can return EPERM when only the zombie leader remains.
	// Verify that no live descendants remain before releasing its PID.
	if killErr == syscall.EPERM {
		members, e := unix.SysctlKinfoProcSlice("kern.proc.pgrp", pid)
		if e == nil && (len(members) == 0 || len(members) == 1 && int(members[0].Proc.P_pid) == pid && members[0].Proc.P_stat == 5) {
			killErr = nil
		}
	}
	err = cmd.Wait()
	if watchErr != nil && watchErr != syscall.ESRCH {
		return 0, watchErr
	}
	if killErr != nil && !errors.Is(killErr, syscall.ESRCH) {
		return 0, killErr
	}
	if err != nil {
		var exit *exec.ExitError
		if !errors.As(err, &exit) || exit.ExitCode() < 0 {
			return 0, err
		}
		return exit.ExitCode(), nil
	}
	return 0, nil
}
