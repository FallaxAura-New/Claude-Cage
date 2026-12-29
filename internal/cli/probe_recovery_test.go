package cli

import (
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"testing"

	"github.com/Lee-xeo/Claude-Cage/internal/vm"
	"github.com/Lee-xeo/Claude-Cage/internal/vmname"
)

func TestStartPreservesVMOnUncertainShare(t *testing.T) {
	for _, tc := range []struct {
		name       string
		readOnly   bool
		vmStart    bool
		recover    bool
		probeReply string
		probeCode  int
		wantError  string
	}{
		{name: "ssh connection recovers", recover: true, probeReply: "env-ok\n", probeCode: 255},
		{name: "remote share reappears", recover: true, probeReply: "env-ok\nprobe-writable\n"},
		{name: "write access recovers", recover: true, probeReply: "env-ok\nshare-ok\nprobe-not-writable\n"},
		{name: "run cannot write", probeReply: "env-ok\nshare-ok\nprobe-not-writable\n", wantError: "could not write to the shared directory"},
		{name: "vm-start cannot write", vmStart: true, probeReply: "env-ok\nshare-ok\nprobe-not-writable\n", wantError: "could not write to the shared directory"},
		{name: "connection stays down", probeCode: 255, wantError: vm.DirectoryProbeFailure},
		{name: "read only VM also needs a reply", readOnly: true, probeCode: 255, wantError: vm.DirectoryProbeFailure},
		{name: "truncated guest response", probeReply: "env-ok\nshare-ok\n", wantError: vm.DirectoryProbeFailure},
	} {
		t.Run(tc.name, func(t *testing.T) {
			se := newStartEnv(t)
			se.base()
			args := []string{"run", "true"}
			if tc.readOnly {
				args = append([]string{"--readonly"}, args...)
			}
			if code := se.run(args...); code != 0 {
				t.Fatalf("initial start: %d %s", code, se.out())
			}
			if tc.vmStart {
				var err error
				args, err = StartArgs(nil)
				if err != nil {
					t.Fatal(err)
				}
			}
			probes := 0
			se.fake.ShellFunc = func(name string, o vm.ShellOpts) int {
				if len(o.Args) > 2 && o.Args[2] == probeScript {
					probes++
					if !tc.recover || probes == 1 {
						fmt.Fprint(o.Stdout, tc.probeReply)
						return tc.probeCode
					}
					// A Windows SSH client may relay the successful reply as CRLF.
					var reply strings.Builder
					output := o.Stdout
					o.Stdout = &reply
					code := se.g.shell(name, o)
					fmt.Fprint(output, strings.ReplaceAll(reply.String(), "\n", "\r\n"))
					return code
				}
				return se.g.shell(name, o)
			}
			se.g.ran = nil
			code := se.run(args...)
			for _, op := range []string{"stop ", "edit ", "start ", "delete "} {
				if strings.Contains("\n"+se.fake.CallLog(), "\n"+op) {
					t.Fatalf("uncertain share changed the VM: %s\n%s", se.out(), se.fake.CallLog())
				}
			}
			if se.fake.VMs[vmname.Name(se.proj)].Status != vm.Running || probes < 2 {
				t.Fatalf("expected to retry on the running VM, got %d probes: %s", probes, se.out())
			}
			if tc.recover {
				if code != 0 || len(se.g.ran) == 0 {
					t.Fatalf("command failed after recovery: %d %s", code, se.out())
				}
			} else if code == 0 || len(se.g.ran) != 0 || !strings.Contains(se.out(), tc.wantError) {
				t.Fatalf("command should stop with a probe diagnostic: %d %s", code, se.out())
			}
			if files, err := os.ReadDir(se.proj); err != nil || len(files) != 0 {
				t.Fatalf("probe left files behind: %v %v", files, err)
			}
		})
	}
}

func TestStartRequiresHostShareMarker(t *testing.T) {
	for _, mode := range []string{"writable", "not writable", "read only"} {
		t.Run(mode, func(t *testing.T) {
			se := newStartEnv(t)
			se.base()
			args := []string{"run", "true"}
			if mode == "read only" {
				args = append([]string{"--readonly"}, args...)
			}
			if code := se.run(args...); code != 0 {
				t.Fatal(se.out())
			}
			// The directory goes away after validation. Even a successful
			// guest write could then be on the VM's own disk.
			t.Chdir(se.home)
			retry := newTestEnv(t, se.fake)
			retry.state, retry.vmDir = se.state, se.proj
			retry.newBack = func() (vm.Backend, error) {
				if err := os.Remove(se.proj); err != nil {
					t.Fatal(err)
				}
				return se.fake, nil
			}
			se.g.lost = mode == "not writable"
			se.g.ran = nil
			code := retry.run(args...)
			if code == 0 || len(se.g.ran) != 0 || !strings.Contains(retry.out(), "host") || !strings.Contains(retry.out(), "could not verify") {
				t.Fatalf("expected a host probe error: %d %s", code, retry.out())
			}
			if se.fake.VMs[vmname.Name(se.proj)].Status != vm.Running || se.fake.CallLog() != "" {
				t.Fatalf("unverified share touched the VM: %s", se.fake.CallLog())
			}
		})
	}
}

func TestReadOnlyHostProjectNeedsMountedShare(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("requires a non-root POSIX user to deny writes to a directory")
	}
	se := newStartEnv(t)
	se.base()
	if err := os.Chmod(se.proj, 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(se.proj, 0o755) })
	// Run the actual probe against the unwritable directory. Only the
	// guest's mount table is simulated.
	kind := "fuse.sshfs"
	se.fake.ShellFunc = func(name string, o vm.ShellOpts) int {
		if len(o.Args) > 2 && o.Args[2] == probeScript {
			args := append([]string(nil), o.Args[1:]...)
			args[1] = "findmnt() { echo \"$KIND\"; }\n" + args[1]
			cmd := exec.Command(o.Args[0], args...)
			cmd.Env = append(os.Environ(), "KIND="+kind)
			cmd.Stdin, cmd.Stdout = o.Stdin, o.Stdout
			if err := cmd.Run(); err != nil {
				t.Fatal(err)
			}
			return 0
		}
		return se.g.shell(name, o)
	}
	if code := se.run("--readonly", "run", "true"); code != 0 || len(se.g.ran) == 0 {
		t.Fatalf("read-only project was refused: %d %s", code, se.out())
	}
	se.g.ran = nil
	kind = "ext4"
	if code := se.run("--readonly", "run", "true"); code == 0 || len(se.g.ran) != 0 || !strings.Contains(se.out(), vm.DirectoryProbeFailure) {
		t.Fatalf("bare directory accepted as a read-only share: %d %s", code, se.out())
	}
	if strings.Contains(se.out(), vm.ShareWriteFailure) {
		t.Fatalf("missing read-only mount reported as a write failure: %s", se.out())
	}
}

func TestStartChecksConnectionAfterShareRepair(t *testing.T) {
	se := newStartEnv(t)
	se.base()
	if code := se.run("run", "true"); code != 0 {
		t.Fatal(se.out())
	}
	se.g.lost = true
	name := vmname.Name(se.proj)
	se.fake.ShellFunc = func(instance string, o vm.ShellOpts) int {
		if len(o.Args) > 2 && o.Args[2] == probeScript && strings.Contains(se.fake.CallLog(), "\nstart "+name+"\n") {
			return 255
		}
		return se.g.shell(instance, o)
	}
	if code := se.run("--repair", "run", "true"); code == 0 || !strings.Contains(se.out(), "could not verify") || strings.Contains(se.out(), "--reset") {
		t.Fatalf("expected a connection error after repair: %d %s", code, se.out())
	}
	if strings.Count(se.fake.CallLog(), "\nstop "+name+"\n") != 1 || se.fake.VMs[name].Status != vm.Running {
		t.Fatalf("expected a single restart to repair the confirmed lost share: %s", se.fake.CallLog())
	}
}
