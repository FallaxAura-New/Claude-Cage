package diagnostics

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestLegacyImportPreservesSourceOnWriteFailure(t *testing.T) {
	for _, data := range []string{"first line\n", "unterminated final line"} {
		t.Run(data, func(t *testing.T) {
			profile := t.TempDir()
			source := filepath.Join(profile, "control.log")
			if err := os.WriteFile(source, []byte(data), 0600); err != nil {
				t.Fatal(err)
			}
			blocker := filepath.Join(profile, "logs")
			if err := os.WriteFile(blocker, []byte("not a directory"), 0600); err != nil {
				t.Fatal(err)
			}
			store := New(profile)
			if err := store.ImportLegacy(profile); err == nil {
				t.Fatal("legacy import reported success when its destination was unavailable")
			}
			got, err := os.ReadFile(source)
			if err != nil || string(got) != data {
				t.Fatalf("source lost or changed on failure: %q, %v", got, err)
			}
			if err := os.Remove(blocker); err != nil {
				t.Fatal(err)
			}
			if err := store.ImportLegacy(profile); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(source); !os.IsNotExist(err) {
				t.Fatalf("success did not remove imported source: %v", err)
			}
			events, err := store.EventsSince(time.Time{}, "legacy")
			if err != nil || len(events) != 1 {
				t.Fatalf("expected one persisted event after retry: %v, %v", events, err)
			}
		})
	}
}
