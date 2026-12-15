package main

import (
	"bytes"
	"fmt"
	"os"
	"runtime"
	"syscall"
	"unsafe"
)

const readFlags = syscall.O_NONBLOCK

func verify(f *os.File, expected string, dir bool) (object, bool) {
	defer runtime.KeepAlive(f)
	var buf [1024]byte
	_, _, errno := syscall.Syscall(syscall.SYS_FCNTL, f.Fd(), syscall.F_GETPATH, uintptr(unsafe.Pointer(&buf[0])))
	if errno != 0 || string(bytes.TrimRight(buf[:], "\x00")) != expected {
		return object{}, false
	}
	info, err := f.Stat()
	if err != nil || info.IsDir() != dir || (!dir && !info.Mode().IsRegular()) {
		return object{}, false
	}
	s := info.Sys().(*syscall.Stat_t)
	return object{fmt.Sprint(s.Dev), fmt.Sprintf("%d:%d:%d", s.Ino, s.Birthtimespec.Sec, s.Birthtimespec.Nsec)}, dir || s.Nlink == 1
}
