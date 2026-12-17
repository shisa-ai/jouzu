package main

import (
	"crypto/rand"
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

func revision(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }

// No destination is opened for writing. An empty expectation means create
// exclusively; a replacement requires the exact original bytes.
func publish(root *os.Root, dir *os.File, path, name string, q request, volume string, confirm func() bool) error {
	const limit = 4 << 20
	if len(q.Content) > limit || strings.ContainsRune(q.Content, 0) || !filepath.IsLocal(name) {
		return denied
	}
	parent := filepath.Dir(path)
	anchor, ok := verify(dir, parent, true)
	if !ok || anchor.volume != volume {
		return denied
	}
	tmp := ".jz-" + rand.Text()
	f, err := root.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return denied
	}
	defer root.Remove(tmp)
	initial, ok := verify(f, filepath.Join(parent, tmp), false)
	if !ok || initial.volume != volume {
		f.Close()
		return denied
	}
	var original object
	if q.Expected != "" {
		old, id, err := checked(root, name, path, false, volume)
		if err != nil {
			f.Close()
			return denied
		}
		original = id
		err = prepareReplacement(old, f)
		old.Close()
		if err != nil {
			f.Close()
			return err
		}
	}
	_, err = f.WriteString(q.Content)
	if f.Close() != nil || err != nil {
		return denied
	}
	// EOF before confirmation cancels the staged write. Recheck the original
	// after confirmation so the wait does not widen the replacement race.
	if !confirm() {
		return denied
	}
	if q.Expected != "" {
		old, id, err := checked(root, name, path, false, volume)
		if err != nil {
			return denied
		}
		data, err := io.ReadAll(io.LimitReader(old, limit+1))
		current, valid := verify(old, path, false)
		info, statErr := old.Stat()
		old.Close()
		if err != nil || statErr != nil || !valid || current != id || id != original || len(data) > limit || revision(data) != q.Expected || info.Mode().Perm()&0200 == 0 {
			return denied
		}
	}
	check, id, err := checked(root, tmp, filepath.Join(parent, tmp), false, volume)
	if err != nil {
		return denied
	}
	check.Close()
	if current, ok := verify(dir, parent, true); !ok || current != anchor || id != initial || control(root) {
		return denied
	}
	if q.Expected == "" {
		return root.Link(tmp, name)
	}
	return root.Rename(tmp, name)
}
