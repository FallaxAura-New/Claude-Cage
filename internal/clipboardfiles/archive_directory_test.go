package clipboardfiles

import (
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestCopyDirectoryWithTrailingSeparator(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "selected-folder")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "child.txt"), []byte("file bytes"), 0600); err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(t.TempDir(), "cache")
	paths, err := copyFiles([]string{dir + string(os.PathSeparator) + string(os.PathSeparator)}, func() (string, error) {
		return root, os.Mkdir(root, 0700)
	})
	if err != nil || len(paths) != 1 || filepath.Base(paths[0]) != "selected-folder" {
		t.Fatalf("copyFiles = %v, %v; want the selected directory", paths, err)
	}
	data, err := os.ReadFile(filepath.Join(paths[0], "child.txt"))
	if err != nil || string(data) != "file bytes" {
		t.Fatalf("copied child = %q, %v", data, err)
	}
}

func TestWriteRejectsFileWithTrailingSeparator(t *testing.T) {
	file := filepath.Join(t.TempDir(), "report.txt")
	if err := os.WriteFile(file, []byte("not a directory"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := Write(io.Discard, []string{file + string(os.PathSeparator)}); err == nil {
		t.Fatal("a path ending in a separator must select a directory")
	}
}

func TestCopyKeepsDirectorySelectedThroughParentOfLink(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "actual", "inside")
	if err := os.MkdirAll(target, 0700); err != nil {
		t.Fatal(err)
	}
	for dir, content := range map[string]string{"actual/picked": "selected", "picked": "other"} {
		folder := filepath.Join(root, dir)
		if err := os.Mkdir(folder, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(folder, "file.txt"), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	link := filepath.Join(root, "alias")
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("directory symlinks unavailable: %v", err)
	}
	// Keep ".." for the OS to interpret, including on Windows.
	selected := link + filepath.FromSlash("/../picked/")
	want, err := os.ReadFile(selected + "file.txt")
	if err != nil {
		t.Fatal(err)
	}
	cache := filepath.Join(t.TempDir(), "cache")
	paths, err := copyFiles([]string{selected}, func() (string, error) {
		return cache, os.Mkdir(cache, 0700)
	})
	if err != nil || len(paths) != 1 {
		t.Fatalf("copyFiles = %v, %v", paths, err)
	}
	got, err := os.ReadFile(filepath.Join(paths[0], "file.txt"))
	if err != nil || string(got) != string(want) {
		t.Fatalf("copied %q, %v; selected %q", got, err, want)
	}
}
