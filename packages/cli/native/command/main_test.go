package main

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestBrokerPipe(t *testing.T) {
	if os.Getenv("JOUZU_TEST_BROKER_PIPE") == "1" {
		main()
		os.Exit(0)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestBrokerPipe$")
	cmd.Env = append(os.Environ(), "JOUZU_TEST_BROKER_PIPE=1")
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	defer input.Close()
	output, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	if err = json.NewEncoder(input).Encode(request{Command: "echo pipe-ok", Seconds: 5}); err != nil {
		t.Fatal(err)
	}
	var result reply
	if err = json.NewDecoder(output).Decode(&result); err != nil {
		t.Fatal(err)
	}
	if err = cmd.Wait(); err != nil || result.Error != "" || result.Code != 0 || strings.TrimSpace(result.Text) != "pipe-ok" {
		t.Fatalf("pipe: %+v %v", result, err)
	}
}

func TestRejectSnapshot(t *testing.T) {
	for _, path := range []string{"../escape", "sub/../escape", "/absolute", `sub\name`, "input:stream", "jouzu-run.cmd", "trailing.", "a//b"} {
		result := execute(context.Background(), request{Command: "echo unsafe", Seconds: 2, Files: map[string]string{path: "no"}})
		if result.Error != invalid.Error() {
			t.Fatalf("%q: %+v", path, result)
		}
	}
}

func TestCaptureLimit(t *testing.T) {
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	c := capture{stop: stop}
	if _, err := c.Write(make([]byte, maxOutput)); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Write([]byte("x")); err == nil || !c.overflow || ctx.Err() == nil || c.buf.Len() != maxOutput {
		t.Fatal("overflow did not cancel the job")
	}
}

func TestBoundary(t *testing.T) {
	base := t.TempDir()
	base, err := filepath.EvalSymlinks(base)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("TMPDIR", base)
	t.Setenv("TMP", base)
	t.Setenv("TEMP", base)
	t.Setenv("JOUZU_FIXTURE_SECRET", "sensitive")
	if err := os.WriteFile(filepath.Join(base, "private"), []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	check := func(command string, seconds int) reply {
		t.Helper()
		result := execute(context.Background(), request{Command: command, Seconds: seconds, Files: map[string]string{"src/input": "hello"}})
		files, err := os.ReadDir(base)
		if err != nil || len(files) != 1 || files[0].Name() != "private" {
			t.Fatalf("unexpected files %v %v", files, err)
		}
		return result
	}
	command := `set -e; test -z "$JOUZU_FIXTURE_SECRET"; /bin/sh -c 'cat src/input > copy'; test "$(cat copy)" = hello; if cat ../../private; then exit 21; fi; if echo no > ../../outside; then exit 22; fi; echo passed`
	if runtime.GOOS == "windows" {
		command = strings.Join([]string{
			`if defined JOUZU_FIXTURE_SECRET exit /b 20`,
			`cmd /d /c type src\input > copy || exit /b 23`,
			`type copy || exit /b 24`,
			`type ..\..\private && exit /b 21`,
			`echo no > ..\..\outside && exit /b 22`,
			`echo passed`, `exit /b 0`,
		}, "\r\n")
	}
	result := check(command, 15)
	if result.Error != "" || result.Code != 0 || !strings.Contains(result.Text, "passed") || (runtime.GOOS == "windows" && !strings.Contains(result.Text, "hello")) {
		t.Fatalf("boundary: %+v", result)
	}
	wait := `sleep 12 & wait`
	if runtime.GOOS == "windows" {
		wait = `cmd /d /c "for /l %%i in (1,1,200000000) do @rem wait"`
	}
	start := time.Now()
	result = check(wait, 1)
	if result.Error != "SANDBOX_TIMEOUT" || time.Since(start) > 6*time.Second {
		t.Fatalf("timeout: %+v", result)
	}
}
