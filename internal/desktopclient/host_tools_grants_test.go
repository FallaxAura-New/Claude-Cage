package desktopclient

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestHostGrantsConcurrentGrantAndRevocation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "host-grants.json")
	workbench, bridge := &HostGrants{Path: path}, &HostGrants{Path: path}
	permissions := []string{"files"}
	for i := range 8 {
		old := fmt.Sprintf("old-%d", i)
		added := hostGrantRemotePlugin + fmt.Sprintf("new-%d", i)
		if err := workbench.Grant(HostGrantPlugin+old, permissions); err != nil {
			t.Fatal(err)
		}

		// Both changes must survive, whichever reaches the file first.
		done := make(chan error)
		go func() { done <- bridge.Grant(added, permissions) }()
		revokeErr := workbench.RevokePlugin(old)
		if err := <-done; err != nil || revokeErr != nil {
			t.Fatalf("grant: %v, revoke: %v", err, revokeErr)
		}
		if bridge.Allowed(HostGrantPlugin+old, permissions) {
			t.Fatal("an unrelated grant restored a revoked plugin")
		}
		if !workbench.Allowed(added, permissions) {
			t.Fatal("revoking another plugin erased the new grant")
		}
	}
}

func TestHostGrantsUnreadableFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "host-grants.json")
	store := &HostGrants{Path: path}
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	if err := store.RevokePlugin("notes"); err == nil {
		t.Error("reported revocation success after a failed read")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}

	const truncated = `{"grants":{"plugin:notes":{}`
	if err := os.WriteFile(path, []byte(truncated), 0600); err != nil {
		t.Fatal(err)
	}
	if store.Allowed(HostGrantPlugin+"notes", nil) {
		t.Fatal("a damaged file authorized a call")
	}
	if err := store.RevokePlugin("notes"); err == nil {
		t.Error("reported revocation success after a failed decode")
	}
	if err := store.Grant(hostGrantRemotePlugin+"other", nil); err == nil {
		t.Error("accepted a new grant over unreadable grants")
	}
	if got, err := os.ReadFile(path); err != nil || string(got) != truncated {
		t.Fatalf("existing grants changed: %q, %v", got, err)
	}
}
