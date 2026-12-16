package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestNetworkProbe(t *testing.T) {
	if len(os.Args) != 5 || os.Args[3] != "--socket-probe" {
		return
	}
	conn, err := net.DialTimeout("tcp4", os.Args[4], 2*time.Second)
	if err == nil {
		conn.Close()
		t.Fatal("connected")
	}
	var timeout net.Error
	if !errors.Is(err, windows.WSAEACCES) && !errors.Is(err, windows.WSAETIMEDOUT) && !(errors.As(err, &timeout) && timeout.Timeout()) {
		t.Fatal(err)
	}
	fmt.Println("socket blocked")
}
func TestNetwork(t *testing.T) {
	t.Logf("elevated host: %t", windows.GetCurrentProcessToken().IsElevated())
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(exe)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, "probe.exe"), data, 0600); err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	control, err := net.DialTimeout("tcp4", listener.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	control.Close()
	server := listener.(*net.TCPListener)
	server.SetDeadline(time.Now().Add(time.Second))
	received, err := server.Accept()
	if err != nil {
		t.Fatal(err)
	}
	received.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var out strings.Builder
	code, err := run(ctx, dir, `probe.exe -test.run=TestNetworkProbe -- --socket-probe `+listener.Addr().String(), &out)
	if err != nil || code != 0 || !strings.Contains(out.String(), "socket blocked") {
		t.Fatalf("socket probe: %d %v %s", code, err, out.String())
	}
	server.SetDeadline(time.Now().Add(250 * time.Millisecond))
	if conn, err := server.Accept(); err == nil {
		conn.Close()
		t.Fatal("sandbox reached listener")
	} else if e, ok := err.(net.Error); !ok || !e.Timeout() {
		t.Fatal(err)
	}
}
