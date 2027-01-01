package clipboardfiles

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The host can rewrite a selected file while its archive is streamed to the
// clipboard receiver. A size check before copying alone cannot detect this.
func TestWriteRejectsConcurrentSameSizeFileEdit(t *testing.T) {
	path := filepath.Join(t.TempDir(), "fixture.txt")
	original := strings.Repeat("a", 131072)
	if err := os.WriteFile(path, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}
	st, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	var wire bytes.Buffer
	modified := false
	out := writerFunc(func(p []byte) (int, error) {
		n, err := wire.Write(p)
		if !modified && len(p) > 512 {
			modified = true
			f, e := os.OpenFile(path, os.O_WRONLY, 0600)
			if e != nil {
				t.Fatal(e)
			}
			if _, e = f.WriteAt([]byte(strings.Repeat("b", len(original))), 0); e != nil {
				t.Fatal(e)
			}
			if e = f.Close(); e != nil {
				t.Fatal(e)
			}
			if e = os.Chtimes(path, st.ModTime().Add(time.Second), st.ModTime().Add(time.Second)); e != nil {
				t.Fatal(e)
			}
		}
		return n, err
	})
	err = Write(out, []string{path})
	if !modified {
		t.Fatal("test did not edit file")
	}
	if err == nil || !strings.Contains(err.Error(), "fixture.txt") || strings.Contains(err.Error(), filepath.Dir(path)) {
		t.Fatalf("expected the changed filename without its host path, got %v", err)
	}
}

func TestWriteReportsTruncatedFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "changes.txt")
	if err := os.WriteFile(path, make([]byte, 128<<10), 0600); err != nil {
		t.Fatal(err)
	}
	out := writerFunc(func(p []byte) (int, error) {
		if len(p) > 512 {
			if err := os.Truncate(path, 0); err != nil {
				t.Fatal(err)
			}
		}
		return len(p), nil
	})
	if err := Write(out, []string{path}); err == nil || !strings.Contains(err.Error(), "changes.txt") {
		t.Fatalf("expected the name of the truncated file, got %v", err)
	}
}

type writerFunc func([]byte) (int, error)

func (w writerFunc) Write(p []byte) (int, error) { return w(p) }
