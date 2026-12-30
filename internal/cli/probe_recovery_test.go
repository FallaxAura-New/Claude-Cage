package cli

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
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
		recover    bool
		probeReply string
		probeCode  int
		wantError  string
	}{
		{name: "ssh connection recovers", recover: true, probeReply: "env-ok\n", probeCode: 255},
		{name: "remote share reappears", recover: true, probeReply: "env-ok\nprobe-writable\n"},
		{name: "write access recovers", recover: true, probeReply: "env-ok\nshare-ok\nprobe-not-writable\n"},
		{name: "visible share refuses writes", probeReply: "env-ok\nshare-ok\nprobe-not-writable\n", wantError: "could not write to the shared directory"},
		{name: "connection stays down", probeCode: 255, wantError: vm.DirectoryProbeFailure},
		{name: "read only VM also needs a reply", readOnly: true, probeCode: 255, wantError: vm.DirectoryProbeFailure},
		{name: "missing env confirmation", probeReply: "share-ok\nprobe-writable\n", wantError: vm.DirectoryProbeFailure},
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
				if code != 0 || len(se.g.ran) != 1 {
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

func TestStartRepairsWriteFailureWhenAsked(t *testing.T) {
	se := newStartEnv(t)
	se.base()
	if code := se.run("run", "true"); code != 0 {
		t.Fatal(se.out())
	}
	se.g.ran = nil
	se.fake.ShellFunc = func(name string, o vm.ShellOpts) int {
		if len(o.Args) > 2 && o.Args[2] == probeScript && !strings.Contains(se.fake.CallLog(), "\nstart "+name+"\n") {
			fmt.Fprintln(o.Stdout, "env-ok\nshare-ok\nprobe-not-writable")
			return 0
		}
		return se.g.shell(name, o)
	}
	if code := se.run("run", "--repair", "true"); code != 0 || len(se.g.ran) != 1 || strings.Count(se.fake.CallLog(), "\nstop ") != 1 {
		t.Fatalf("expected a single repair and run: %d %s", code, se.out())
	}
}

func TestStartRejectsReplacedShare(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires a POSIX guest shell and paths")
	}
	for _, tc := range []struct {
		name        string
		mode        os.FileMode
		readOnly    bool
		duringProbe bool
	}{
		{name: "before marker creation", mode: 0o755},
		{name: "after marker creation", mode: 0o755, duringProbe: true},
		{name: "cannot create marker on the host", mode: 0o555},
		{name: "cannot verify a read-only share", mode: 0o555, readOnly: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.mode == 0o555 && os.Geteuid() == 0 {
				t.Skip("root can still create a marker")
			}
			se := newStartEnv(t)
			se.base()
			args := []string{"run", "true"}
			if tc.readOnly {
				args = []string{"run", "--readonly", "true"}
			}
			if code := se.run(args...); code != 0 {
				t.Fatal(se.out())
			}
			// The guest still serves the old directory at the same mountpoint.
			t.Chdir(se.home)
			se.vmDir = se.proj
			old := filepath.Join(se.home, "previous")
			replace := func() {
				checkProbeFixture(t, os.Rename(se.proj, old))
				checkProbeFixture(t, os.Mkdir(se.proj, tc.mode))
				if tc.readOnly {
					checkProbeFixture(t, os.Chmod(old, 0o555))
				}
			}
			if !tc.duringProbe {
				replace()
			}
			home, _ := localGuest(t, se)
			env := filepath.Join(home, ".agent-vm.env")
			checkProbeFixture(t, os.WriteFile(env, []byte("SOURCE=prior\n"), 0o600))
			shell := se.fake.ShellFunc
			se.fake.ShellFunc = func(name string, o vm.ShellOpts) int {
				if len(o.Args) > 2 && o.Args[2] == probeScript {
					if _, err := os.Stat(old); os.IsNotExist(err) {
						replace()
					}
					for i := 4; i <= 6; i++ {
						o.Args[i] = strings.Replace(o.Args[i], se.proj, old, 1)
					}
					return shell(name, o)
				}
				return se.g.shell(name, o)
			}
			se.g.ran = nil
			if code := se.run(args...); code == 0 || len(se.g.ran) != 0 || strings.Contains(se.fake.CallLog(), "stop ") {
				t.Fatalf("used or restarted a VM with the wrong share: %d %s", code, se.out())
			}
			if data, err := os.ReadFile(env); err != nil || string(data) != "SOURCE=prior\n" {
				t.Fatalf("guest environment changed before confirming the share: %q %v", data, err)
			}
			for _, dir := range []string{old, se.proj} {
				if files, err := os.ReadDir(dir); err != nil || len(files) != 0 {
					t.Fatalf("probe left files behind: %v %v", files, err)
				}
			}
		})
	}
}

// A failed project env import must not let a previous value reach either
// the project runtime or the command. Both load the env through .zshenv.
func TestGuestProbeEnvRecovery(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("requires POSIX permissions and an unprivileged user")
	}
	se := newStartEnv(t)
	se.base()
	home, _ := localGuest(t, se)
	write := func(path, body string) {
		t.Helper()
		checkProbeFixture(t, os.WriteFile(path, []byte(body), 0o600))
	}
	write(filepath.Join(home, ".zshenv"), `[ -f "$HOME/.agent-vm.env" ] && { set -a; . "$HOME/.agent-vm.env"; set +a; }`)
	write(filepath.Join(se.proj, ".agent-vm.runtime.sh"), "#!/bin/sh\necho runtime=$FLAG\n")
	write(se.state.Path("env"), "FLAG=shared\r\n")
	project := filepath.Join(se.proj, ".agent-vm.env")
	run := func(want string) {
		t.Helper()
		code := se.run("run", "sh", "-c", `echo command=$FLAG`)
		out := se.out()
		if want == "" {
			if code == 0 || strings.Contains(out, "runtime=") || strings.Contains(out, "command=") || strings.Contains(se.fake.CallLog(), "stop ") {
				t.Fatalf("ran with an unpublished env or stopped the VM: %d %s", code, out)
			}
		} else if code != 0 || !strings.Contains(out, "runtime="+want+"\n") || !strings.Contains(out, "command="+want+"\n") {
			t.Fatalf("expected %q in both shells: %d %s", want, code, out)
		}
	}
	write(project, "FLAG=prior\n")
	run("prior")
	write(project, "FLAG=project\n")
	checkProbeFixture(t, os.Chmod(project, 0))
	run("shared")
	if !strings.Contains(se.out(), "Warning:") {
		t.Fatal("unreadable project env was silently ignored")
	}
	checkProbeFixture(t, os.Chmod(project, 0o600))
	run("project")

	// The guest cannot stage a new file in its home.
	write(project, "FLAG=next\n")
	checkProbeFixture(t, os.Chmod(home, 0o555))
	defer os.Chmod(home, 0o755)
	run("")
	checkProbeFixture(t, os.Chmod(home, 0o755))
	run("next")
}

func TestGuestProbeDuringChange(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires a POSIX shell and paths")
	}
	for _, tc := range []struct {
		name, script, reply, env string
		wantErr                  bool
	}{
		{"interrupted", `touch() { command touch "$@" && echo created && kill -TERM "$$"; }`, "created", "prior", true},
		{"incomplete project env", `awk() { echo truncated; echo failed >&2; return 1; }`, "failed", "prior", true},
		{"partial write", `touch() { command touch "$@" && return 1; }`, "probe-not-writable", "right\n", false},
		{"mount replaced", `mount=$1
cat() { command cat && cp "$mount/marker" "$mount.next" && mv "$mount" "$mount.old" && mv "$mount.next" "$mount"; }`, "probe-missing", "prior", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir, home := filepath.Join(t.TempDir(), "mount"), t.TempDir()
			checkProbeFixture(t, os.Mkdir(dir, 0o755))
			checkProbeFixture(t, os.Mkdir(dir+".next", 0o755))
			checkProbeFixture(t, os.WriteFile(filepath.Join(dir, "marker"), nil, 0o600))
			checkProbeFixture(t, os.WriteFile(filepath.Join(dir, "X=Y"), []byte("right\n"), 0o600))
			checkProbeFixture(t, os.WriteFile(filepath.Join(dir+".next", "X=Y"), []byte("wrong\n"), 0o600))
			env := filepath.Join(home, ".agent-vm.env")
			checkProbeFixture(t, os.WriteFile(env, []byte("prior"), 0o600))
			cmd := exec.Command("sh", "-c", tc.script+"\n"+probeScript, "sh", dir, filepath.Join(dir, "X=Y"), "", "marker")
			cmd.Env = []string{"HOME=" + home, "PATH=" + os.Getenv("PATH")}
			out, err := cmd.CombinedOutput()
			if (err != nil) != tc.wantErr || !strings.Contains(string(out), tc.reply) {
				t.Fatalf("unexpected probe result: %v %s", err, out)
			}
			if data, err := os.ReadFile(env); err != nil || string(data) != tc.env {
				t.Fatalf("guest env: %q %v", data, err)
			}
			for _, root := range []string{home, filepath.Dir(dir)} {
				checkProbeFixture(t, filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
					if strings.HasPrefix(filepath.Base(path), ".agent-vm") && path != env {
						t.Errorf("probe left %s", path)
					}
					return err
				}))
			}
		})
	}
}

func checkProbeFixture(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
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
