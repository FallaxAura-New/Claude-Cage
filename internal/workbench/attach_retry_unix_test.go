//go:build !windows

package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"al.essio.dev/pkg/shellescape"
	"github.com/Lee-xeo/Claude-Cage/internal/cage"
	"github.com/Lee-xeo/Claude-Cage/internal/managedproxy"
)

func TestStartRepairsInterruptedGuestBeforeCheckingRestartedProxy(t *testing.T) {
	t.Setenv("TMPDIR", "/tmp")
	s := transferMountServer(t, true, "current")
	cfg, err := loadConfig(s.configPath)
	if err != nil {
		t.Fatal(err)
	}
	gate, err := cage.NewEgressGate(cfg)
	if err != nil {
		t.Fatal(err)
	}
	stop, err := cage.StartGateControl(s.configPath, s.instanceDir(), gate)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(stop)
	physical, validate, start := physicalProxyInterface, validateProxyCore, startProxyCore
	t.Cleanup(func() { physicalProxyInterface, validateProxyCore, startProxyCore = physical, validate, start })
	physicalProxyInterface = func(context.Context) (string, error) { return "test-uplink", nil }
	validateProxyCore = func(context.Context, string, managedproxy.Store) error { return nil }
	startProxyCore = func(context.Context, string, managedproxy.Store) error { return nil }
	home := t.TempDir()
	mobileTestSSHRewrite(t, s, home, []string{"HOME=" + home, "PATH=/usr/bin:/bin"}, func(command string) string {
		if strings.Contains(command, "/etc/workbench/components.updating") {
			return `printf '{"token":"guest-token"}\nvnc-secret\nnull\nupdating\n'`
		}
		return ":"
	})
	// Stop at the repair command. A failed repair must still leave the
	// guest offline, even though the proxy has restarted successfully.
	s.exe = filepath.Join(home, "controller")
	marker := filepath.Join(home, "repair-attempted")
	if err := os.WriteFile(s.exe, []byte("#!/bin/sh\n[ \"$1\" = vm-start ] && touch "+shellescape.Quote(marker)+"\nexit 1\n"), 0700); err != nil {
		t.Fatal(err)
	}
	err = s.startEnvironment(false)
	if _, statErr := os.Stat(marker); statErr != nil || err == nil || gate.Status().Mode != cage.GateClosed {
		t.Fatalf("repair not reached or failed open: marker=%v err=%v gate=%s", statErr, err, gate.Status().Mode)
	}
}

func TestComponentUpdateAfterControllerHandoff(t *testing.T) {
	t.Setenv("TMPDIR", "/tmp")
	for _, intent := range []string{"resume", "paused", "stopped", "pause-during-start"} {
		t.Run(intent, func(t *testing.T) {
			s := transferMountServer(t, true, "current")
			cfg, err := loadConfig(s.configPath)
			if err != nil {
				t.Fatal(err)
			}
			gate, err := cage.NewEgressGate(cfg)
			if err != nil {
				t.Fatal(err)
			}
			stop, err := cage.StartGateControl(s.configPath, s.instanceDir(), gate)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(stop)
			s.networkPaused = intent == "paused"
			if intent == "stopped" {
				if err := s.changeProxy("stop", proxyInput{}, nil); err != nil {
					t.Fatal(err)
				}
			}
			home := t.TempDir()
			s.exe = "/usr/bin/true"
			manifest, _ := json.Marshal(cage.RequiredGuestManifest())
			mobileTestSSHRewrite(t, s, home, []string{"HOME=" + home, "PATH=/usr/bin:/bin"}, func(command string) string {
				if strings.Contains(command, "/etc/workbench/components.updating") {
					return "printf '%s\\n' " + shellescape.Quote("{\"token\":\"guest-token\"}\nvnc-secret\n"+string(manifest))
				}
				return ":"
			})
			installMockBrowserTransport(s, func(*http.Request) (*http.Response, error) { return okHealthResponse(), nil })
			physical, validate, start := physicalProxyInterface, validateProxyCore, startProxyCore
			t.Cleanup(func() { physicalProxyInterface, validateProxyCore, startProxyCore = physical, validate, start })
			physicalProxyInterface = func(context.Context) (string, error) { return "test-uplink", nil }
			validateProxyCore = func(context.Context, string, managedproxy.Store) error { return nil }
			starts := 0
			var checked atomic.Bool
			startProxyCore = func(_ context.Context, _ string, p managedproxy.Store) error {
				starts++
				if gate.Status().Mode != cage.GateClosed || p.Endpoint() != cfg.ProxyURL {
					t.Fatal("proxy recovery changed the route or opened the gate before checks")
				}
				if intent == "pause-during-start" {
					return s.pauseNetworkNow("pause during update")
				}
				// Observe the real safety check, then pause before external requests.
				serveDelayCore(t, s.profile, func(w http.ResponseWriter, r *http.Request) {
					if strings.HasSuffix(r.URL.Path, "/delay") && gate.Status().Mode == cage.GateChecking {
						checked.Store(true)
					}
					if err := s.pauseNetworkNow("end test"); err != nil {
						t.Error(err)
					}
					w.Write([]byte(`{"delay":1}`))
				})
				return nil
			}
			err = s.synchronizeEnvironment()
			wantStarts := 1
			if intent == "paused" || intent == "stopped" {
				wantStarts = 0
			}
			if intent == "resume" {
				if !checked.Load() || !errors.Is(err, context.Canceled) {
					t.Fatalf("update did not reach network verification: checked=%v err=%v", checked.Load(), err)
				}
			} else if err != nil || checked.Load() {
				t.Fatalf("offline update: checked=%v err=%v", checked.Load(), err)
			}
			if starts != wantStarts || !s.networkPaused || !s.ready || gate.Status().Mode != cage.GateClosed {
				t.Fatalf("starts=%d paused=%v ready=%v gate=%s err=%v", starts, s.networkPaused, s.ready, gate.Status().Mode, err)
			}
		})
	}
}

func TestAttachRetriesTransientSSHWithCurrentManifest(t *testing.T) {
	s := transferMountServer(t, true, "current")
	manifest, err := json.Marshal(cage.RequiredGuestManifest())
	if err != nil {
		t.Fatal(err)
	}
	snapshot := "{\"token\":\"guest-token\"}\nvnc-secret\n" + string(manifest)
	var attempts atomic.Int32
	home := t.TempDir()
	mobileTestSSHRewrite(t, s, home, []string{"HOME=" + home, "PATH=/usr/bin:/bin"}, func(command string) string {
		if !strings.Contains(command, "/etc/workbench/components.updating") {
			return ":"
		}
		if attempts.Add(1) == 1 {
			return "exit 255"
		}
		return "printf '%s\\n' " + shellescape.Quote(snapshot)
	})
	installMockBrowserTransport(s, func(*http.Request) (*http.Response, error) { return okHealthResponse(), nil })
	if err := s.attach(); err != nil {
		t.Fatal(err)
	}
	if attempts.Load() != 2 || !s.ready || s.guestUpdateRequired {
		t.Fatalf("after SSH retry: attempts=%d ready=%t update=%t", attempts.Load(), s.ready, s.guestUpdateRequired)
	}
}

func TestMonitorReportsEnvironmentControlFailure(t *testing.T) {
	s := transferMountServer(t, true, "current")
	s.ready, s.networkPaused = true, true
	installMockBrowserTransport(s, func(*http.Request) (*http.Response, error) {
		return nil, errors.New("browser health unavailable")
	})
	home := t.TempDir()
	manifest, err := json.Marshal(cage.RequiredGuestManifest())
	if err != nil {
		t.Fatal(err)
	}
	var attempts atomic.Int32
	mobileTestSSHRewrite(t, s, home, []string{"HOME=" + home, "PATH=/usr/bin:/bin"}, func(command string) string {
		if !strings.Contains(command, "/etc/workbench/components.updating") {
			return ":"
		}
		if attempts.Add(1) <= 2 {
			return "exit 255"
		}
		return "printf '%s\\n' " + shellescape.Quote("{\"token\":\"guest-token\"}\nvnc-secret\n"+string(manifest))
	})

	// A browser health failure alone is not evidence of an SSH failure.
	// After SSH recovers the browser can still be unhealthy.
	skipped, failures := 0, 0
	for tick := 1; tick <= 4; tick++ {
		generation := s.guestUpdateGeneration
		s.runEnvironmentMonitorTick(&skipped, &failures)
		if tick == 3 {
			// A slow version read can still publish a component warning
			// after SSH fails. Both facts must reach the workbench.
			s.noteGuestUpdateRequired(generation)
		}
		w := request(s, "GET", "/api/status", "", "", true)
		var status map[string]any
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &status) != nil {
			t.Fatalf("tick %d: status HTTP %d", tick, w.Code)
		}
		if status["vm_running"] != true || status["ready"] != (tick == 1) || status["network_paused"] != true {
			t.Fatalf("tick %d: running=%v ready=%v paused=%v", tick, status["vm_running"], status["ready"], status["network_paused"])
		}
		failure, published := status["environment_control_failure"]
		if status["environment_update_required"] != (tick == 3) {
			t.Fatalf("tick %d: update=%v", tick, status["environment_update_required"])
		}
		if tick != 3 {
			if published {
				t.Fatalf("tick %d: unexpected control failure %v", tick, failure)
			}
			continue
		}
		if failure != "transport" || attempts.Load() != 2 {
			t.Fatalf("after %d SSH attempts: expected transport, got %v", attempts.Load(), failure)
		}
		t.Run("workbench", func(t *testing.T) {
			node, err := exec.LookPath("node")
			if err != nil {
				t.Skip("checking the workbench status label requires Node.js")
			}
			cmd := exec.CommandContext(t.Context(), node, "--input-type=module", "-e", `
import { readFileSync } from "node:fs";
import { environmentControlLabel } from "../../ui/src/safety-state.mjs";
console.log(environmentControlLabel(JSON.parse(readFileSync(0, "utf8")), key => key));
`)
			cmd.Stdin = w.Body
			if output, err := cmd.CombinedOutput(); err != nil || !strings.Contains(string(output), "SSH") {
				t.Fatalf("missing SSH diagnosis: %v %s", err, output)
			}
		})
	}

	// The same failed manual check survives a successful SSH read while
	// the browser remains unhealthy. A new check must report its own error.
	failCheck := func() {
		attempts.Store(0)
		if w := request(s, "POST", "/api/safety/check", s.origin, "{}", true); w.Code != http.StatusOK {
			t.Fatal(w.Code)
		}
		s.jobs.workers.Wait()
	}
	checkStatus := func(rechecked bool) {
		t.Helper()
		w := request(s, "GET", "/api/status", s.origin, "", true)
		var status struct {
			Ready     bool `json:"ready"`
			Rechecked bool `json:"environment_control_rechecked"`
			Job       Job  `json:"job"`
		}
		if json.Unmarshal(w.Body.Bytes(), &status) != nil || status.Ready || status.Rechecked != rechecked ||
			!strings.Contains(status.Job.Error, "environment.control.attach") {
			t.Fatalf("rechecked=%t ready=%t error=%q", status.Rechecked, status.Ready, status.Job.Error)
		}
	}
	failCheck()
	checkStatus(false)
	s.runEnvironmentMonitorTick(&skipped, &failures)
	checkStatus(true)
	failCheck()
	checkStatus(false)
}
