// The broker accepts only a snapshot supplied on stdin. It never opens the
// project, uses a repository shell, or copies child-created files back.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const maxOutput = 1 << 20

var denied = errors.New("SANDBOX_BACKEND_UNAVAILABLE")
var invalid = errors.New("SANDBOX_PATH_DENIED")

type request struct {
	Command string
	Files   map[string]string
	Seconds int
}
type reply struct {
	Text  string `json:"text"`
	Code  int    `json:"code"`
	Error string `json:"error,omitempty"`
}

type capture struct {
	sync.Mutex
	buf      bytes.Buffer
	stop     context.CancelFunc
	overflow bool
}

func (c *capture) Write(p []byte) (int, error) {
	c.Lock()
	defer c.Unlock()
	if len(p) > maxOutput-c.buf.Len() {
		c.overflow = true
		c.stop()
		return 0, errors.New("output limit")
	}
	return c.buf.Write(p)
}

func execute(ctx context.Context, q request) (out reply) {
	if q.Command == "" || len(q.Command) > 8192 || strings.ContainsRune(q.Command, 0) || q.Seconds < 1 || q.Seconds > 300 || len(q.Files) > 64 {
		return reply{Error: "SANDBOX_INVALID_COMMAND"}
	}
	base, err := os.MkdirTemp("", "jouzu-run-")
	if err != nil {
		return reply{Error: denied.Error()}
	}
	defer func(path string) {
		if os.RemoveAll(path) != nil {
			out = reply{Error: "SANDBOX_CLEANUP_FAILED"}
		}
	}(base)
	base, err = filepath.EvalSymlinks(base)
	if err != nil {
		return reply{Error: denied.Error()}
	}
	dir := filepath.Join(base, "work")
	if os.Mkdir(dir, 0700) != nil {
		return reply{Error: denied.Error()}
	}
	total := 0
	for name, text := range q.Files {
		total += len(text)
		if strings.EqualFold(name, "jouzu-run.cmd") || total > 4<<20 || !filepath.IsLocal(name) || strings.ContainsAny(name, "\\:\x00") || len(name) > 512 {
			return reply{Error: invalid.Error()}
		}
		for _, part := range strings.Split(name, "/") {
			if part == "" || part == "." || part == ".." || strings.HasSuffix(part, ".") || strings.HasSuffix(part, " ") {
				return reply{Error: invalid.Error()}
			}
		}
		dest := filepath.Join(dir, name)
		if os.MkdirAll(filepath.Dir(dest), 0700) != nil {
			return reply{Error: invalid.Error()}
		}
		f, err := os.OpenFile(dest, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
		if err != nil {
			return reply{Error: invalid.Error()}
		}
		_, err = f.WriteString(text)
		if f.Close() != nil || err != nil {
			return reply{Error: invalid.Error()}
		}
	}
	ctx, stop := context.WithTimeout(ctx, time.Duration(q.Seconds)*time.Second)
	defer stop()
	c := &capture{stop: stop}
	code, err := run(ctx, dir, q.Command, c)
	c.Lock()
	defer c.Unlock()
	if c.overflow {
		return reply{Error: "SANDBOX_OUTPUT_LIMIT"}
	}
	if ctx.Err() != nil {
		return reply{Error: "SANDBOX_TIMEOUT"}
	}
	if err != nil {
		return reply{Error: denied.Error()}
	}
	out.Text = c.buf.String()
	if !utf8.ValidString(out.Text) {
		return reply{Error: "SANDBOX_INVALID_OUTPUT"}
	}
	out.Code = code
	return out
}

func main() {
	var q request
	decoder := json.NewDecoder(io.LimitReader(os.Stdin, 27<<20))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&q) != nil {
		os.Exit(1)
	}
	// Keep stdin open as a lifetime signal, including on abrupt host exit.
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _, _ = io.Copy(io.Discard, os.Stdin); cancel() }()
	if json.NewEncoder(os.Stdout).Encode(execute(ctx, q)) != nil {
		os.Exit(1)
	}
}
