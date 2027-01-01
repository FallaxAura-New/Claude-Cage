package hostimage

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadRejectsIncompleteOrTrailingImageRecordData(t *testing.T) {
	state := t.TempDir()
	plan := Plan{Host: Identity{System: "debian-12", Version: "12", Arch: "amd64"}, Version: "12", Format: "qcow2",
		Path: filepath.Join(state, "image.qcow2"), Digest: "sha256:" + strings.Repeat("a", 64)}
	if err := Save(state, plan); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(state, sourceRecord)
	original, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, tail := range []struct{ name, content string }{
		{"second record", "{}"},
		{"incomplete appended record", "{"},
		{"oversized whitespace", strings.Repeat(" ", 32<<10)},
	} {
		t.Run(tail.name, func(t *testing.T) {
			raw := append(append([]byte{}, original...), tail.content...)
			if err := os.WriteFile(path, raw, 0600); err != nil {
				t.Fatal(err)
			}
			if _, err := Load(state); err == nil {
				t.Fatal("accepted a damaged or oversized saved image choice")
			}
			preserved, err := os.ReadFile(path)
			if err != nil || string(preserved) != string(raw) {
				t.Fatalf("changed damaged record: %v", err)
			}
		})
	}
	if err := os.WriteFile(path, append(original, ' ', '\n'), 0600); err != nil {
		t.Fatal(err)
	}
	if got, err := Load(state); err != nil || got != plan {
		t.Fatalf("valid choice with trailing whitespace: %+v %v", got, err)
	}
}
