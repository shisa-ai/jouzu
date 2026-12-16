package main

import (
	"context"
	"crypto/rand"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Installed-only: the OS maintains per-user state for the duration of the job.
var userenv = windows.NewLazySystemDLL("userenv.dll")
var createProfile = userenv.NewProc("CreateAppContainerProfile")
var deleteProfile = userenv.NewProc("DeleteAppContainerProfile")

type securityCapabilities struct {
	sid             *windows.SID
	capabilities    *windows.SIDAndAttributes
	count, reserved uint32
}

const (
	securityAttribute   = 0x20009
	jobListAttribute    = 0x2000d
	tokenIsAppContainer = 29
)

func scratch(dir string, sid *windows.SID) error {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return err
	}
	sd, err := windows.SecurityDescriptorFromString("D:P(A;OICI;FA;;;" + user.User.Sid.String() + ")(A;OICI;0x1301bf;;;" + sid.String() + ")S:(ML;OICI;NW;;;LW)")
	if err != nil {
		return err
	}
	d, _, err := sd.DACL()
	if err != nil {
		return err
	}
	s, _, err := sd.SACL()
	if err != nil {
		return err
	}
	return windows.SetNamedSecurityInfo(dir, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION|windows.LABEL_SECURITY_INFORMATION, nil, nil, d, s)
}

func run(ctx context.Context, dir, command string, out io.Writer) (result int, failure error) {
	if strings.ContainsAny(command, "\x00") {
		return 0, denied
	}
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return 0, err
	}
	exe := filepath.Join(system, "cmd.exe")
	var nonce [16]byte
	if _, err = rand.Read(nonce[:]); err != nil {
		return 0, err
	}
	name, _ := windows.UTF16PtrFromString(fmt.Sprintf("Jouzu.Command.%x", nonce))
	var sid *windows.SID
	if hr, _, _ := createProfile.Call(uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(name)), 0, 0, uintptr(unsafe.Pointer(&sid))); hr != 0 || sid == nil {
		return 0, fmt.Errorf("profile: %x", hr)
	}
	defer func() {
		if hr, _, _ := deleteProfile.Call(uintptr(unsafe.Pointer(name))); hr != 0 {
			failure = fmt.Errorf("delete: %x", hr)
		}
	}()
	defer windows.FreeSid(sid)
	script, err := os.OpenFile(filepath.Join(dir, "jouzu-run.cmd"), os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if err != nil {
		return 0, err
	}
	_, err = script.WriteString("@echo off\r\n" + command + "\r\n")
	if script.Close() != nil || err != nil {
		return 0, denied
	}
	if err = scratch(dir, sid); err != nil {
		return 0, fmt.Errorf("scratch: %w", err)
	}
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, err
	}
	defer windows.CloseHandle(job)
	var limits windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | windows.JOB_OBJECT_LIMIT_ACTIVE_PROCESS | windows.JOB_OBJECT_LIMIT_JOB_MEMORY
	limits.BasicLimitInformation.ActiveProcessLimit = 32
	limits.JobMemoryLimit = 1 << 30
	if _, err = windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
		return 0, err
	}
	reader, writer, err := os.Pipe()
	if err != nil {
		return 0, err
	}
	defer reader.Close()
	defer writer.Close()
	input, end, err := os.Pipe()
	if err != nil {
		return 0, err
	}
	end.Close()
	defer input.Close()
	handles := [2]windows.Handle{windows.Handle(input.Fd()), windows.Handle(writer.Fd())}
	for _, h := range handles {
		if err = windows.SetHandleInformation(h, windows.HANDLE_FLAG_INHERIT, windows.HANDLE_FLAG_INHERIT); err != nil {
			return 0, err
		}
	}
	attrs, err := windows.NewProcThreadAttributeList(3)
	if err != nil {
		return 0, err
	}
	defer attrs.Delete()
	caps := securityCapabilities{sid: sid}
	for _, a := range []struct {
		key  uintptr
		p    unsafe.Pointer
		size uintptr
	}{
		{securityAttribute, unsafe.Pointer(&caps), unsafe.Sizeof(caps)},
		{jobListAttribute, unsafe.Pointer(&job), unsafe.Sizeof(job)},
		{windows.PROC_THREAD_ATTRIBUTE_HANDLE_LIST, unsafe.Pointer(&handles[0]), unsafe.Sizeof(handles)},
	} {
		if err = attrs.Update(a.key, a.p, a.size); err != nil {
			return 0, fmt.Errorf("attribute %x: %w", a.key, err)
		}
	}
	var si windows.StartupInfoEx
	si.Cb = uint32(unsafe.Sizeof(si))
	si.ProcThreadAttributeList = attrs.List()
	si.Flags = windows.STARTF_USESTDHANDLES
	si.StdInput = handles[0]
	si.StdOutput = handles[1]
	si.StdErr = handles[1]
	env := utf16.Encode([]rune(strings.Join([]string{"APPDATA=" + dir, "ComSpec=" + exe, "HOME=" + dir, "LOCALAPPDATA=" + dir, "PATH=" + system, "SystemRoot=" + filepath.Dir(system), "TEMP=" + dir, "TMP=" + dir, "USERPROFILE=" + dir, "windir=" + filepath.Dir(system)}, "\x00") + "\x00\x00"))
	app, _ := windows.UTF16PtrFromString(exe)
	cmd, _ := windows.UTF16PtrFromString(`cmd.exe /d /q /c .\jouzu-run.cmd`)
	cwd, _ := windows.UTF16PtrFromString(dir)
	var pi windows.ProcessInformation
	flags := uint32(windows.CREATE_SUSPENDED | windows.CREATE_NO_WINDOW | windows.EXTENDED_STARTUPINFO_PRESENT | windows.CREATE_UNICODE_ENVIRONMENT)
	err = windows.CreateProcess(app, cmd, nil, nil, true, flags, &env[0], cwd, &si.StartupInfo, &pi)
	runtime.KeepAlive(attrs)
	if err != nil {
		return 0, fmt.Errorf("create: %w", err)
	}
	defer windows.CloseHandle(pi.Thread)
	defer windows.CloseHandle(pi.Process)
	defer windows.TerminateJobObject(job, 1)
	writer.Close()
	input.Close()
	var token windows.Token
	if err = windows.OpenProcessToken(pi.Process, windows.TOKEN_QUERY, &token); err != nil {
		return 0, err
	}
	defer token.Close()
	var yes, size uint32
	if err = windows.GetTokenInformation(token, tokenIsAppContainer, (*byte)(unsafe.Pointer(&yes)), 4, &size); err != nil || yes != 1 {
		return 0, denied
	}
	// Verify the token contains no capability grants before the first instruction.
	var groups windows.Tokengroups
	if err = windows.GetTokenInformation(token, 30, (*byte)(unsafe.Pointer(&groups)), uint32(unsafe.Sizeof(groups)), &size); err != nil || groups.GroupCount != 0 {
		return 0, denied
	}
	if _, err = windows.ResumeThread(pi.Thread); err != nil {
		return 0, err
	}
	drained := make(chan error, 1)
	go func() { _, e := io.Copy(out, reader); drained <- e }()
	for ctx.Err() == nil {
		status, e := windows.WaitForSingleObject(pi.Process, 50)
		if e != nil {
			return 0, e
		}
		if status == windows.WAIT_OBJECT_0 {
			break
		}
	}
	var code uint32
	err = windows.GetExitCodeProcess(pi.Process, &code)
	if err != nil {
		return 0, err
	}
	if err = windows.TerminateJobObject(job, 1); err != nil {
		return 0, err
	}
	// Pipe EOF alone is not proof that a detached child has stopped.
	deadline := time.Now().Add(2 * time.Second)
	for {
		var accounting struct {
			Times                                 [4]int64
			PageFaults, Total, Active, Terminated uint32
		}
		if err = windows.QueryInformationJobObject(job, windows.JobObjectBasicAccountingInformation, uintptr(unsafe.Pointer(&accounting)), uint32(unsafe.Sizeof(accounting)), nil); err != nil {
			return 0, err
		}
		if accounting.Active == 0 {
			break
		}
		if time.Now().After(deadline) {
			return 0, denied
		}
		time.Sleep(10 * time.Millisecond)
	}
	select {
	case err = <-drained:
	case <-time.After(2 * time.Second):
		return 0, denied
	}
	return int(code), err
}
