// File handle broker. The host applies the name and protected-root policy;
// this process verifies the filesystem object before returning any data.
package main

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

var denied = errors.New("denied")

type request struct{ Root, Identity, Op, Path, Expected, Content string }
type response struct {
	Identity string   `json:"identity,omitempty"`
	Text     string   `json:"text"`
	Entries  []string `json:"entries"`
}

type object struct{ volume, id string }

func valid(name string) bool {
	return utf8.ValidString(name) && fs.ValidPath(name) && name != "." && !strings.ContainsAny(name, "\\:/\x00") && !strings.HasSuffix(name, ".") && !strings.HasSuffix(name, " ")
}

func control(root *os.Root) bool {
	present := func(name string) bool { _, err := root.Lstat(name); return !errors.Is(err, fs.ErrNotExist) }
	return present("HEAD") && (present("objects") || present("commondir"))
}

// Open only a single component relative to the previous pinned directory.
// Root alone permits links inside the tree. Check the opened handle's actual
// path as well, including case and Windows short-name expansion.
func checked(root *os.Root, name, expected string, dir bool, volume string) (*os.File, object, error) {
	var zero object
	info, err := root.Lstat(name)
	if err != nil || info.IsDir() != dir || (!dir && !info.Mode().IsRegular()) || info.Mode()&os.ModeSymlink != 0 {
		return nil, zero, denied
	}
	f, err := root.OpenFile(name, os.O_RDONLY|readFlags, 0)
	if err != nil {
		return nil, zero, denied
	}
	obj, ok := verify(f, expected, dir)
	if !ok || (volume != "" && volume != obj.volume) {
		f.Close()
		return nil, zero, denied
	}
	return f, obj, nil
}

func process(q request, confirm func() bool) (response, error) {
	var out response
	if !filepath.IsAbs(q.Root) || filepath.Clean(q.Root) != q.Root {
		return out, denied
	}
	root, err := os.OpenRoot(q.Root)
	if err != nil {
		return out, denied
	}
	defer func() { root.Close() }()
	dir, anchor, err := checked(root, ".", q.Root, true, "")
	if err != nil {
		return out, denied
	}
	defer func() { dir.Close() }()
	if control(root) {
		return out, denied
	}
	identity := anchor.volume + ":" + anchor.id
	if q.Op == "open" {
		out.Identity = identity
		return out, nil
	}
	if q.Identity != identity || !fs.ValidPath(q.Path) || (q.Op != "list" && q.Op != "read" && q.Op != "stage") {
		return out, denied
	}
	path := q.Root
	if q.Path != "." {
		parts := strings.Split(q.Path, "/")
		if len(parts) > 128 {
			return out, denied
		}
		for i, name := range parts {
			if !valid(name) {
				return out, denied
			}
			path = filepath.Join(path, name)
			if q.Op == "stage" && i == len(parts)-1 {
				return out, publish(root, dir, path, name, q, anchor.volume, confirm)
			}
			if q.Op == "read" && i == len(parts)-1 {
				f, obj, err := checked(root, name, path, false, anchor.volume)
				if err != nil {
					return out, denied
				}
				defer f.Close()
				const limit = 4 << 20
				data, err := io.ReadAll(io.LimitReader(f, limit+1))
				if err != nil || len(data) > limit || !utf8.Valid(data) {
					return out, denied
				}
				if current, ok := verify(f, path, false); !ok || current != obj {
					return out, denied
				}
				out.Text = string(data)
				return out, nil
			}
			info, err := root.Lstat(name)
			if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
				return out, denied
			}
			next, err := root.OpenRoot(name)
			if err != nil {
				return out, denied
			}
			root.Close()
			root = next
			child, _, err := checked(root, ".", path, true, anchor.volume)
			if err != nil {
				return out, denied
			}
			dir.Close()
			dir = child
			if control(root) {
				return out, denied
			}
		}
	}
	if q.Op != "list" {
		return out, denied
	}
	out.Entries = []string{}
	for len(out.Entries) < 500 {
		items, err := dir.ReadDir(64)
		if err == io.EOF {
			break
		}
		if err != nil {
			return out, denied
		}
		for _, item := range items {
			name := item.Name()
			if !valid(name) {
				continue
			}
			f, _, err := checked(root, name, filepath.Join(path, name), item.IsDir(), anchor.volume)
			if err != nil {
				continue
			}
			f.Close()
			if item.IsDir() {
				sub, err := root.OpenRoot(name)
				if err != nil {
					continue
				}
				hidden := control(sub)
				sub.Close()
				if hidden {
					continue
				}
				name += "/"
			}
			out.Entries = append(out.Entries, name)
			if len(out.Entries) == 500 {
				break
			}
		}
	}
	return out, nil
}

func main() {
	var q request
	decoder := json.NewDecoder(io.LimitReader(os.Stdin, 26<<20))
	if decoder.Decode(&q) != nil {
		os.Exit(1)
	}
	out, err := process(q, func() bool {
		if _, err := io.WriteString(os.Stdout, "ready\n"); err != nil {
			return false
		}
		var commit bool
		return decoder.Decode(&commit) == nil && commit
	})
	if err != nil {
		os.Exit(1)
	}
	if json.NewEncoder(os.Stdout).Encode(out) != nil {
		os.Exit(1)
	}
}
