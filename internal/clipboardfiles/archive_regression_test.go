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
			if _, e = f.WriteAt([]byte(strings.Repeat("b", 65536)), 65536); e != nil {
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
	if err := Write(out, []string{path}); err == nil {
		t.Fatal("reported success after selected file changed while being streamed")
	}
	if !modified {
		t.Fatal("test did not edit file")
	}
}

type writerFunc func([]byte) (int, error)

func (w writerFunc) Write(p []byte) (int, error) { return w(p) }
