package main

import (
	"fmt"
	"os"
	"runtime"
	"strings"
	"syscall"
	"unsafe"
)

const readFlags = 0

var finalName = syscall.NewLazyDLL("kernel32.dll").NewProc("GetFinalPathNameByHandleW")

func verify(f *os.File, expected string, dir bool) (object, bool) {
	defer runtime.KeepAlive(f)
	h := syscall.Handle(f.Fd())
	var info syscall.ByHandleFileInformation
	var zero object
	if syscall.GetFileInformationByHandle(h, &info) != nil || info.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0 || (info.FileAttributes&syscall.FILE_ATTRIBUTE_DIRECTORY != 0) != dir || (!dir && info.NumberOfLinks != 1) {
		return zero, false
	}
	var buf [32768]uint16
	n, _, _ := finalName.Call(uintptr(h), uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)), 0)
	if n == 0 || n >= uintptr(len(buf)) || strings.TrimPrefix(syscall.UTF16ToString(buf[:n]), `\\?\`) != expected {
		return zero, false
	}
	return object{fmt.Sprint(info.VolumeSerialNumber), fmt.Sprintf("%x:%x:%x:%x", info.FileIndexHigh, info.FileIndexLow, info.CreationTime.HighDateTime, info.CreationTime.LowDateTime)}, true
}
