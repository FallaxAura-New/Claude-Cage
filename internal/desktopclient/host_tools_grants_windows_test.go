package desktopclient

import (
	"os"
	"path/filepath"
	"testing"
	"testing/synctest"
)

// A Windows reader without delete sharing can block replacement even
// though the writer owns the grants lock.
func TestHostGrantsRevokeWhileRecordIsOpen(t *testing.T) {
	for _, name := range []string{"reader closes", "reader stays open"} {
		t.Run(name, func(t *testing.T) {
			store := &HostGrants{Path: filepath.Join(t.TempDir(), "host-grants.json")}
			key := HostGrantPlugin + "notes"
			if err := store.Grant(key, nil); err != nil {
				t.Fatal(err)
			}
			reader, err := os.Open(store.Path)
			if err != nil {
				t.Fatal(err)
			}
			defer reader.Close()
			synctest.Test(t, func(t *testing.T) {
				done := make(chan error, 1)
				go func() { done <- store.RevokePlugin("notes") }()
				synctest.Wait()
				select {
				case err := <-done:
					t.Fatalf("revoke returned while the record was open: %v", err)
				default:
				}
				if name == "reader closes" {
					if err := reader.Close(); err != nil {
						t.Fatal(err)
					}
					if err := <-done; err != nil || store.Allowed(key, nil) {
						t.Fatalf("grant survived a short read: %v", err)
					}
				} else {
					if err := <-done; err == nil || !store.Allowed(key, nil) {
						t.Fatalf("failed replacement must report failure and preserve the record: %v", err)
					}
					if err := reader.Close(); err != nil {
						t.Fatal(err)
					}
					if err := store.RevokePlugin("notes"); err != nil || store.Allowed(key, nil) {
						t.Fatalf("retry after timeout: %v", err)
					}
				}
			})
			if files, err := filepath.Glob(filepath.Join(filepath.Dir(store.Path), ".cage-write-*")); err != nil || len(files) != 0 {
				t.Fatalf("temporary records left behind: %v %v", files, err)
			}
		})
	}
}
