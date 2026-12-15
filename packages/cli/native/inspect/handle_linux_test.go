// Linux exercises the broker protocol in tests only. Production uses the
// existing descriptor-based TypeScript backend on Linux.
package main

import (
	"fmt"
	"os"
	"syscall"
)

const readFlags = syscall.O_NONBLOCK

func verify(f *os.File, expected string, dir bool) (object, bool) {
	path, err := os.Readlink(fmt.Sprintf("/proc/self/fd/%d", f.Fd()))
	if err != nil || path != expected {
		return object{}, false
	}
	info, err := f.Stat()
	if err != nil || info.IsDir() != dir || (!dir && !info.Mode().IsRegular()) {
		return object{}, false
	}
	s := info.Sys().(*syscall.Stat_t)
	return object{fmt.Sprint(s.Dev), fmt.Sprint(s.Ino)}, dir || s.Nlink == 1
}
