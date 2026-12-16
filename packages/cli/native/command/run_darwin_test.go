package main

import (
	"context"
	"fmt"
	"net"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestNetwork(t *testing.T) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	result := execute(context.Background(), request{Command: fmt.Sprintf("/usr/bin/nc -vz -w1 127.0.0.1 %d", listener.Addr().(*net.TCPAddr).Port), Seconds: 5})
	if result.Error != "" || result.Code == 0 || !strings.Contains(result.Text, "Operation not permitted") {
		t.Fatalf("connection: %+v", result)
	}
}
func TestChildren(t *testing.T) {
	result := execute(context.Background(), request{Command: `/bin/sleep 30 >/dev/null 2>&1 & echo $!`, Seconds: 5})
	pid, err := strconv.Atoi(strings.TrimSpace(result.Text))
	if err != nil || pid < 2 || result.Code != 0 || result.Error != "" {
		t.Fatalf("launch: %+v", result)
	}
	for deadline := time.Now().Add(2 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		if syscall.Kill(pid, 0) == syscall.ESRCH {
			return
		}
	}
	t.Fatal("background child survived")
}
