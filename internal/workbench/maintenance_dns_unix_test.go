//go:build !windows

// The fake OpenSSH host uses Unix executables and ownership checks.
package workbench

import (
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Lee-xeo/Claude-Cage/internal/cage"
)

func TestMaintenanceFlushesCachedDNSFailureBeforeMirrorProbe(t *testing.T) {
	if cage.ContainerOnly {
		t.Skip("cloud-only builds have no virtual machine startup")
	}
	// Capture the script sent by the real startup and maintenance entry points.
	// Never run the system setup or contact a guest.
	h := newFakeSSHHost(t)
	h.dir(t, "usr/bin")
	if err := os.WriteFile(h.path("usr/bin/ssh"), []byte("#!/bin/sh\ncat\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	s, gate := interfaceMonitorServer(t)
	gate.Close("startup")
	for _, tc := range []struct {
		name, mode, want string
	}{
		{"startup", "available", "fresh 1"},
		{"resolver unavailable", "missing", "SERVFAIL 0"},
		{"flush failed", "failed", "SERVFAIL 1"},
		{"tool update", "available", "SERVFAIL 0"},
		{"refresh running services", "available", "SERVFAIL 0"},
		{"app install", "available", "SERVFAIL 0"},
		{"forwarded startup", "available", "SERVFAIL 0"},
		{"container startup", "available", "SERVFAIL 0"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var script strings.Builder
			var err error
			switch tc.name {
			case "tool update":
				err = RunMaintenanceScript(t.Context(), s.configPath, "true", &script, io.Discard)
			case "app install":
				err = runInstallMaintenanceScript(t.Context(), s.configPath, "true", maintenanceOptions{allowedAPTAppID: "example"}, &script, io.Discard)
			default:
				target := s
				if tc.name == "forwarded startup" || tc.name == "container startup" {
					target = testServer(t) // no gate control socket
				}
				if tc.name == "container startup" {
					if err := writePrivate(filepath.Join(target.profile, "container.json"), map[string]string{}); err != nil {
						t.Fatal(err)
					}
				}
				err = StartGuestServices(t.Context(), target.configPath, tc.name != "refresh running services", &script, io.Discard)
			}
			if err != nil {
				t.Fatal(err)
			}
			if gate.Status().Mode != cage.GateClosed {
				t.Fatal("maintenance opened the ordinary network gate")
			}
			before, after, ok := strings.Cut(script.String(), cage.DebianPrepareScript)
			if !ok {
				t.Fatal("missing Debian preparation")
			}
			if strings.Contains(after, "resolvectl flush-caches") {
				t.Fatal("unexpected DNS flush after mirror preparation")
			}
			// Simulate the cached answer at the first mirror probe. Bash sees
			// only these stubs, even on a host that has sudo and resolvectl.
			const stub = `cache=SERVFAIL
calls=0
mktemp() { echo "$TMPDIR"; }
rm() { :; }
cage_apt_sources_dir="$TMPDIR/no-sources"
if [ "$mode" != missing ]; then
  resolvectl() {
    [ "$*" = flush-caches ] || exit 41
    calls=$((calls + 1))
    [ "$mode" != failed ] || return 1
    cache=fresh
  }
fi
sudo() {
  if [ "$1" = install ]; then return 0; fi
  [ "$1" = resolvectl ] && [ "$mode" != missing ] || exit 42
  "$@"
}
`
			cmd := exec.Command(h.bash, "-se")
			cmd.Env = []string{"PATH=" + t.TempDir(), "TMPDIR=" + t.TempDir(), "mode=" + tc.mode}
			cmd.Stdin = strings.NewReader(stub + before + "echo \"$cache $calls\"\n)\n")
			out, err := cmd.Output()
			if err != nil || strings.TrimSpace(string(out)) != tc.want {
				t.Fatalf("mirror probe saw %q, want %q: %v", out, tc.want, err)
			}
		})
	}
}
