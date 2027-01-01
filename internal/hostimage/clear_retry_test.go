package hostimage

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestClearLinuxTemplateResumesAfterTemplateAlreadyRemoved(t *testing.T) {
	state := t.TempDir()
	plan := Plan{Host: Identity{System: "debian-12", Version: "12", Arch: "amd64"}, Version: "12", Format: "qcow2",
		Path: filepath.Join(state, "image.qcow2"), Digest: "sha256:" + strings.Repeat("a", 64)}
	if err := os.WriteFile(plan.Path, []byte("image retained"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := WriteLinuxTemplate(state, plan); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(state, "guest-media")
	// Simulate interruption immediately after the first removal in ClearLinuxTemplate.
	if err := os.Remove(filepath.Join(dir, "host-system.yaml")); err != nil {
		t.Fatal(err)
	}
	other := plan
	other.Digest = "sha256:" + strings.Repeat("b", 64)
	if err := ClearLinuxTemplate(state, other); err == nil {
		t.Fatal("clear accepted another system choice")
	}
	if current, err := Load(dir); err != nil || current != plan {
		t.Fatalf("unrelated clear altered stored choice: %+v %v", current, err)
	}
	if err := ClearLinuxTemplate(state, plan); err != nil {
		t.Fatal(err)
	}
	if err := ClearLinuxTemplate(state, plan); err != nil {
		t.Fatalf("repeated clear: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, sourceRecord)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("clear reported success but left a stale system source record: %v", err)
	}
	if got, err := LinuxTemplate(state); err != nil || got != "template:debian-13" {
		t.Fatalf("clean state cannot install a new default environment: %q %v", got, err)
	}
	if data, err := os.ReadFile(plan.Path); err != nil || string(data) != "image retained" {
		t.Fatalf("installer media changed: %q %v", data, err)
	}
}

func TestClearLinuxTemplateChecksBothRecords(t *testing.T) {
	state := t.TempDir()
	plan := Plan{Host: Identity{System: "debian-12", Version: "12", Arch: "amd64"}, Version: "12", Format: "qcow2",
		Path: filepath.Join(state, "image.qcow2"), Digest: "sha256:" + strings.Repeat("a", 64)}
	if err := WriteLinuxTemplate(state, plan); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(state, "guest-media")
	other := plan
	other.Digest = "sha256:" + strings.Repeat("b", 64)
	if err := Save(dir, other); err != nil {
		t.Fatal(err)
	}
	if err := ClearLinuxTemplate(state, plan); err == nil {
		t.Fatal("removed a different selection")
	}
	if got, err := Load(dir); err != nil || got != other {
		t.Fatal("selection lost", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "host-system.yaml")); err != nil {
		t.Fatal(err)
	}
}

func TestClearLinuxTemplatePreservesUnverifiedLinks(t *testing.T) {
	for _, name := range []string{"host-system.yaml", sourceRecord, "guest-media"} {
		t.Run(name, func(t *testing.T) {
			state := t.TempDir()
			plan := Plan{Host: Identity{System: "debian-12", Version: "12", Arch: "amd64"}, Version: "12", Format: "qcow2",
				Path: filepath.Join(state, "image.qcow2"), Digest: "sha256:" + strings.Repeat("a", 64)}
			if err := WriteLinuxTemplate(state, plan); err != nil {
				t.Fatal(err)
			}
			dir := filepath.Join(state, "guest-media")
			if err := os.Remove(filepath.Join(dir, "host-system.yaml")); err != nil {
				t.Fatal(err)
			}
			// A disconnected file is not a missing choice. A linked directory
			// must not let a retry remove another directory's matching record.
			link, target := filepath.Join(dir, name), filepath.Join(state, "offline")
			switch name {
			case sourceRecord:
				if err := os.Remove(link); err != nil {
					t.Fatal(err)
				}
			case "guest-media":
				link = dir
				if err := os.Rename(dir, target); err != nil {
					t.Fatal(err)
				}
			}
			if err := os.Symlink(target, link); err != nil {
				t.Skipf("symlink unavailable: %v", err)
			}
			if err := ClearLinuxTemplate(state, plan); err == nil {
				t.Error("accepted a linked image choice")
			}
			if got, err := os.Readlink(link); err != nil || got != target {
				t.Errorf("image choice link lost: %q, %v", got, err)
			}
			if name != sourceRecord {
				if got, err := Load(dir); err != nil || got != plan {
					t.Errorf("changed the matching source record: %+v, %v", got, err)
				}
			}
		})
	}
}
