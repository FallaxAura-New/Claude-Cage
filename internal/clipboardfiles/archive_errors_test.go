package clipboardfiles

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCopyKeepsDestinationPreparationError(t *testing.T) {
	source := filepath.Join(t.TempDir(), "fixture.txt")
	if err := os.WriteFile(source, []byte("contents"), 0600); err != nil {
		t.Fatal(err)
	}
	expected := errors.New("fixture destination unavailable")
	if files, err := copyFiles([]string{source}, func() (string, error) {
		return "", expected
	}); len(files) != 0 || !errors.Is(err, expected) {
		t.Fatalf("copyFiles = %v, %v; want destination error %v", files, err, expected)
	}
}

func TestCopyKeepsSourceReadError(t *testing.T) {
	source := filepath.Join(t.TempDir(), "absent.txt")
	if files, err := copyFiles([]string{source}, func() (string, error) {
		return os.MkdirTemp(t.TempDir(), "cache-")
	}); len(files) != 0 || err == nil || !strings.Contains(err.Error(), "无法读取所选剪贴板文件") {
		t.Fatalf("copyFiles = %v, %v; want source read error", files, err)
	}
}

func TestCopyKeepsRejectedDestinationName(t *testing.T) {
	source := filepath.Join(t.TempDir(), "test-folder")
	if err := os.Mkdir(source, 0700); err != nil {
		t.Fatal(err)
	}
	// A colon is a valid filename on POSIX, but intentionally disallowed
	// by the cross-platform clipboard destination.
	if err := os.WriteFile(filepath.Join(source, "nested:report"), []byte("contents"), 0600); err != nil {
		t.Skipf("source filesystem does not support colon: %v", err)
	}
	root := filepath.Join(t.TempDir(), "owned-cache")
	files, err := copyFiles([]string{source}, func() (string, error) {
		return root, os.Mkdir(root, 0700)
	})
	if len(files) != 0 || err == nil || !strings.Contains(err.Error(), "剪贴板文件名称无效") {
		t.Fatalf("copyFiles = %v, %v; want filename error", files, err)
	}
	if _, err := os.Stat(root); !os.IsNotExist(err) {
		t.Fatalf("failed copy left its partial cache: %v", err)
	}
}
