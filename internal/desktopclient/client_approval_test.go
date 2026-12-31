package desktopclient

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Lee-xeo/Claude-Cage/internal/desktop"
	"github.com/Lee-xeo/Claude-Cage/internal/hostbridge"
	"github.com/Lee-xeo/Claude-Cage/internal/remotehost"
)

func TestClientRequiresWindowForEveryRemotePluginUse(t *testing.T) {
	p := t.TempDir()
	g := NewGateway(p)
	defer g.Close()
	g.ClientOnly = true
	var broker UIApprovalBroker
	defer broker.Close()
	g.UIApprovalAsk = broker.Ask
	// Never open a system prompt in this test.
	g.approvalAsk = func(context.Context, string, string) (desktop.Scope, bool) {
		t.Error("unexpected non-window fallback")
		return desktop.Deny, true
	}
	m := hostbridge.Manifest{Name: "calendar", Permissions: []string{"network"}}
	// An old grant must not silently authorize the selected server.
	grants := &HostGrants{Path: filepath.Join(p, "host-grants.json")}
	if err := grants.Grant(hostGrantRemotePlugin+m.Name, m.Permissions); err != nil {
		t.Fatal(err)
	}
	svc := g.ensureRemotePluginServices(&remotehost.Session{Context: t.Context()}, "remote", p)
	ask := svc.bridge.localApprove(m)
	req := hostbridge.ToolRequest{Plugin: m.Name, Tool: "read", Arguments: "{}"}
	if err := ask(t.Context(), req); err == nil {
		t.Fatal("request without a window was approved")
	}
	events, unsubscribe := broker.Subscribe()
	defer unsubscribe()
	verify := func(scope desktop.Scope) {
		t.Helper()
		done := make(chan error, 1)
		go func() { done <- ask(t.Context(), req) }()
		timer := time.NewTimer(3 * time.Second)
		defer timer.Stop()
		answered := false
		for {
			select {
			case e := <-events:
				if e.Request == nil {
					continue
				}
				if !e.Request.ForceAsk || e.Request.Plugin != m.Name || e.Request.HostName != "remote" {
					t.Fatalf("unexpected prompt: %+v", e.Request)
				}
				if err := broker.Respond(e.Request.ID, desktop.Always); !errors.Is(err, ErrApprovalAlwaysNotAllowed) {
					t.Fatalf("permanent grant accepted: %v", err)
				}
				if err := broker.Respond(e.Request.ID, scope); err != nil {
					t.Fatal(err)
				}
				answered = true
			case err := <-done:
				if !answered || (err == nil) != (scope == desktop.Once) {
					t.Fatalf("requested %v, got %v", scope, err)
				}
				return
			case <-timer.C:
				t.Fatal("window received no approval request")
			}
		}
	}
	verify(desktop.Once)
	verify(desktop.Deny)
}

func TestRemoteBridgedPluginAlwaysGrantAllowsLongArguments(t *testing.T) {
	p := t.TempDir()
	g := NewGateway(p)
	defer g.Close()
	var asked atomic.Int32
	g.approvalAsk = func(context.Context, string, string) (desktop.Scope, bool) {
		asked.Add(1)
		return desktop.Always, true
	}
	m := hostbridge.Manifest{Name: "notes-cli", Permissions: []string{"files"}}
	svc := g.ensureRemotePluginServices(&remotehost.Session{Context: t.Context()}, "remote", p)
	ask := svc.bridge.localApprove(m)

	longArgs := `{"body":"` + strings.Repeat("x", HostApprovalCommandMax+200) + `"}`
	// Unapproved oversized call is refused without prompting.
	if err := ask(t.Context(), hostbridge.ToolRequest{Plugin: m.Name, Tool: "write", Arguments: longArgs}); err == nil {
		t.Fatal("oversized remote-bridged plugin call passed before Always grant")
	}
	if asked.Load() != 0 {
		t.Fatalf("asked %d times before grant, want 0", asked.Load())
	}

	// Grant Always with a normal call.
	if err := ask(t.Context(), hostbridge.ToolRequest{Plugin: m.Name, Tool: "write", Arguments: `{"body":"ok"}`}); err != nil {
		t.Fatalf("initial remote-bridged call failed: %v", err)
	}
	if asked.Load() != 1 {
		t.Fatalf("asked %d times, want 1", asked.Load())
	}

	// Subsequent oversized call passes without re-prompting; NUL bytes stay refused.
	if err := ask(t.Context(), hostbridge.ToolRequest{Plugin: m.Name, Tool: "write", Arguments: longArgs}); err != nil {
		t.Fatalf("long remote-bridged call after Always grant failed: %v", err)
	}
	if asked.Load() != 1 {
		t.Fatalf("asked %d times after Always grant, want 1", asked.Load())
	}
	if err := ask(t.Context(), hostbridge.ToolRequest{Plugin: m.Name, Tool: "write", Arguments: "{\"body\":\"a\x00b\"}"}); err == nil || !strings.Contains(err.Error(), "NUL") {
		t.Fatalf("NUL byte remote-bridged call = %v, want NUL refusal", err)
	}

	// The workbench can revoke both grants while the client is still sharing
	// this plugin. Keep using the same bridge and approval callback.
	workbench := &HostGrants{Path: filepath.Join(p, "host-grants.json")}
	if err := workbench.RevokePlugin(m.Name); err != nil {
		t.Fatal(err)
	}
	longCall := hostbridge.ToolRequest{Plugin: m.Name, Tool: "write", Arguments: longArgs}
	if err := ask(t.Context(), longCall); err == nil || !strings.Contains(err.Error(), "too long") || asked.Load() != 1 {
		t.Fatalf("oversized call after revocation: err=%v asked=%d", err, asked.Load())
	}
	if err := ask(t.Context(), hostbridge.ToolRequest{Plugin: m.Name, Tool: "write", Arguments: "{}"}); err != nil || asked.Load() != 2 {
		t.Fatalf("short call should prompt again: err=%v asked=%d", err, asked.Load())
	}
	if err := ask(t.Context(), longCall); err != nil || asked.Load() != 2 {
		t.Fatalf("oversized call after reapproval: err=%v asked=%d", err, asked.Load())
	}
}

func TestRemotePluginGrantSaveFailureApprovesOnlyCurrentCall(t *testing.T) {
	p := t.TempDir()
	// A directory in place of the grants file makes the first save fail.
	path := filepath.Join(p, "host-grants.json")
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	asked := 0
	bridge := NewClientPluginBridgeManager(&remotehost.Session{Context: t.Context()}, "remote", p, func(context.Context, string, string) (desktop.Scope, bool) {
		asked++
		if asked == 1 {
			return desktop.Always, true
		}
		return desktop.Deny, true
	})
	defer bridge.Close()
	ask := bridge.localApprove(hostbridge.Manifest{Name: "notes-cli", Permissions: []string{"files"}})
	short := hostbridge.ToolRequest{Plugin: "notes-cli", Tool: "write", Arguments: "{}"}
	if err := ask(t.Context(), short); err != nil {
		t.Fatalf("confirmed call failed: %v", err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	long := short
	long.Arguments = `{"body":"` + strings.Repeat("中", 1330) + `"}`
	if err := ask(t.Context(), long); err == nil || !strings.Contains(err.Error(), "too long") || asked != 1 {
		t.Fatalf("oversized call after failed save: err=%v asked=%d", err, asked)
	}
	if err := ask(t.Context(), short); err == nil || !strings.Contains(err.Error(), "did not approve") || asked != 2 {
		t.Fatalf("short call should prompt again and honor denial: err=%v asked=%d", err, asked)
	}
}
