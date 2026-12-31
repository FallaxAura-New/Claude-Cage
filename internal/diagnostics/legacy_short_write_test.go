//go:build darwin || linux

package diagnostics

import (
	"errors"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

// Windows does not support RLIMIT_FSIZE. The store's rotation path is shared.
func TestLegacyImportRetriesAfterShortWrite(t *testing.T) {
	const child = "CAGE_TEST_SHORT_LOG_WRITE"
	if profile := os.Getenv(child); profile != "" {
		// Limit only this child and restore its limit before writing coverage.
		var original syscall.Rlimit
		if err := syscall.Getrlimit(syscall.RLIMIT_FSIZE, &original); err != nil {
			t.Fatal(err)
		}
		limit := original
		limit.Cur = 37 // Only a prefix of the event fits.
		signal.Ignore(syscall.SIGXFSZ)
		if err := syscall.Setrlimit(syscall.RLIMIT_FSIZE, &limit); err != nil {
			t.Fatal(err)
		}
		err := New(profile).ImportLegacy(profile)
		if restoreErr := syscall.Setrlimit(syscall.RLIMIT_FSIZE, &original); restoreErr != nil {
			t.Fatal(restoreErr)
		}
		if !errors.Is(err, syscall.EFBIG) && !errors.Is(err, io.ErrShortWrite) {
			t.Fatalf("expected a short write, got %v", err)
		}
		return
	}

	profile := t.TempDir()
	source := filepath.Join(profile, "control.log")
	const message = "recover this last line"
	if err := os.WriteFile(source, []byte(message), 0600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestLegacyImportRetriesAfterShortWrite$")
	cmd.Env = append(os.Environ(), child+"="+profile)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("limited import: %v: %s", err, out)
	}
	store := New(profile)
	if err := store.ImportLegacy(profile); err != nil {
		t.Fatal(err)
	}
	events, err := store.EventsSince(time.Time{}, "legacy")
	if err != nil || len(events) != 1 || events[0].Message != message {
		t.Fatalf("unreadable event after retry: %+v, %v", events, err)
	}
}
