package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestBoundary(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(base, "project")
	must := func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.Mkdir(root, 0700))
	must(os.Mkdir(filepath.Join(root, "src"), 0700))
	must(os.WriteFile(filepath.Join(root, "src", "notes"), []byte("hello"), 0600))
	must(os.WriteFile(filepath.Join(base, "outside"), []byte("private"), 0600))
	must(os.Link(filepath.Join(base, "outside"), filepath.Join(root, "alias")))
	must(os.WriteFile(filepath.Join(root, "bad"), []byte{255}, 0600))
	q := request{Root: root, Op: "open"}
	result, err := run(q)
	must(err)
	q.Identity = result.Identity
	q.Op = "read"
	q.Path = "src/notes"
	result, err = run(q)
	must(err)
	if result.Text != "hello" {
		t.Fatal("wrong content")
	}
	q.Op = "publish"
	q.Content = "changed"
	if _, err = run(q); err == nil {
		t.Fatal("created over existing file")
	}
	q.Expected = "wrong"
	if _, err = run(q); err == nil {
		t.Fatal("stale change accepted")
	}
	q.Expected = revision([]byte("hello"))
	_, err = run(q)
	must(err)
	if value, err := os.ReadFile(filepath.Join(root, "src", "notes")); err != nil || string(value) != "changed" {
		t.Fatal("wrong replacement")
	}
	q.Expected = ""
	q.Path = "src/new"
	_, err = run(q)
	must(err)
	q.Expected = revision([]byte("private"))
	q.Path = "alias"
	if _, err = run(q); err == nil {
		t.Fatal("replaced hardlink")
	}
	q.Op = "list"
	q.Path = "."
	result, err = run(q)
	must(err)
	if len(result.Entries) != 2 {
		t.Fatal(result.Entries)
	}
	q.Op = "read"
	for _, name := range []string{"../outside", "alias", "src/../alias", "bad", "src/notes:stream", "src\\notes", "SRC/notes"} {
		q.Path = name
		if _, err = run(q); err == nil {
			t.Fatalf("accepted %q", name)
		}
	}
	if os.Symlink("src", filepath.Join(root, "link")) == nil {
		q.Path = "link/notes"
		if _, err = run(q); err == nil {
			t.Fatal("followed link")
		}
	}
	must(os.Rename(root, root+"-old"))
	must(os.Mkdir(root, 0700))
	q.Op = "list"
	q.Path = "."
	if _, err = run(q); err == nil {
		t.Fatal("accepted replacement root")
	}
}
