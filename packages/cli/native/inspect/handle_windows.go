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

var (
	advapi      = syscall.NewLazyDLL("advapi32.dll")
	getSecurity = advapi.NewProc("GetSecurityInfo")
	getControl  = advapi.NewProc("GetSecurityDescriptorControl")
	setSecurity = advapi.NewProc("SetSecurityInfo")
	reopen      = syscall.NewLazyDLL("kernel32.dll").NewProc("ReOpenFile")
)

// Mode bits on Windows describe the read-only attribute, not the access list.
// Copy the DACL through pinned handles before staging any of the new content.
func prepareReplacement(old, staged *os.File) error {
	defer runtime.KeepAlive(old)
	defer runtime.KeepAlive(staged)
	const fileObject, daclInfo, protected, protectedInfo = 1, 4, 0x1000, 0x80000000
	const readControl, writeDAC = 0x20000, 0x40000
	var descriptor, acl uintptr
	status, _, _ := getSecurity.Call(old.Fd(), fileObject, daclInfo, 0, 0, uintptr(unsafe.Pointer(&acl)), 0, uintptr(unsafe.Pointer(&descriptor)))
	if status != 0 {
		return fmt.Errorf("read access list: %w", syscall.Errno(status))
	}
	defer syscall.LocalFree(syscall.Handle(descriptor))
	var control uint16
	var revision uint32
	ok, _, _ := getControl.Call(descriptor, uintptr(unsafe.Pointer(&control)), uintptr(unsafe.Pointer(&revision)))
	if ok == 0 || acl == 0 {
		return denied
	}
	flags := uintptr(daclInfo)
	if control&protected != 0 {
		flags |= protectedInfo
	}
	h, _, err := reopen.Call(staged.Fd(), writeDAC|readControl, syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE|syscall.FILE_SHARE_DELETE, 0)
	if syscall.Handle(h) == syscall.InvalidHandle {
		return fmt.Errorf("reopen: %w", err)
	}
	defer syscall.CloseHandle(syscall.Handle(h))
	status, _, _ = setSecurity.Call(h, fileObject, flags, 0, 0, acl, 0)
	if status != 0 {
		return fmt.Errorf("apply access list: %w", syscall.Errno(status))
	}
	return nil
}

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
