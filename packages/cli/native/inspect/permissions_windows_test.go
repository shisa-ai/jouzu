package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestProtectedAccessList(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(root, "notes")
	if err := os.WriteFile(file, []byte("old"), 0600); err != nil {
		t.Fatal(err)
	}
	icacls := func(args ...string) string {
		out, err := exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", "icacls.exe"), append([]string{file}, args...)...).CombinedOutput()
		if err != nil {
			t.Fatalf("icacls: %s: %v", out, err)
		}
		return string(out)
	}
	inherited := icacls()
	icacls("/inheritance:d")
	protected := icacls()
	if protected == inherited {
		t.Fatal("fixture needs an inherited access list")
	}
	id, err := process(request{Root: root, Op: "open"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, err = process(request{Root: root, Identity: id.Identity, Op: "stage", Path: "notes", Content: "new", Expected: revision([]byte("old"))}, func() bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	if icacls() != protected {
		t.Fatal("replacement changed the access list")
	}
}
