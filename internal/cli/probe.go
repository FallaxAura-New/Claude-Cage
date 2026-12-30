//go:build !cage_cloud

package cli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/Lee-xeo/Claude-Cage/internal/paths"
	"github.com/Lee-xeo/Claude-Cage/internal/vm"
)

// probeResult is what the guest answered.
type probeResult struct {
	writable     string // "true", "false", or "lost": the share is not mounted
	runtimeFound bool
}

// The guest's side of the probe, its arguments the project's path, the
// project's env file and runtime script (by their paths in the VM), and the
// token the host put in the project. Work inside the verified directory,
// then recheck the mount path before publishing the env and result.
const probeScript = `
p="$1/.agent-vm-write-probe.$$"
if [ -n "$4" ]; then
    cd -P "$1" && [ -f "$4" ] || { echo probe-missing; exit 0; }
    set -- "$1" "${2#"$1"/}" "${3#"$1"/}" "$4"
    p=".agent-vm-write-probe.$$"
fi
envfile="$HOME/.agent-vm.env"
tmp="$envfile.$$"
[ ! -e "$tmp" ] && [ ! -L "$tmp" ] || exit 1
trap 'rm -f "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
(umask 077 && set -C && cat > "$tmp") || exit 1
if [ -n "$2" ] && [ -f "$2" ]; then
    # A failed open leaves the shared env intact. A failed append may be partial.
    { awk '{ sub(/\r$/, ""); print }' >> "$tmp" || exit 1; } < "$2" || echo project-env-unreadable
fi
[ -z "$3" ] || [ ! -f "$3" ] || echo runtime-found
[ ! -e "$p" ] && [ ! -L "$p" ] || exit 1
trap 'rm -f "$p"; exit 1' HUP INT TERM
if touch "$p" 2>/dev/null; then
    result=probe-writable
else
    result=probe-not-writable
fi
[ ! -e "$p" ] || rm -f "$p" || exit 1
trap 'exit 1' HUP INT TERM
if [ -n "$4" ]; then
    [ -f "$1/$4" ] && [ "$1" -ef . ] || { echo probe-missing; exit 0; }
    echo share-ok
fi
[ ! -d "$envfile" ] && mv -f "$tmp" "$envfile" || exit 1
echo env-ok
echo "$result"`

// An incomplete reply says nothing about the shares. A completed mismatch
// must repeat before it can cause a restart or a failed scratch start.
func (s *start) verifyShare(payload, guestEnv, guestRuntime, want string) (probeResult, error) {
	// During startup Ctrl-C must unwind the probe and its marker cleanup.
	// The command has its own signal handling once startup finishes.
	ctx, stop := signal.NotifyContext(s.ctx, os.Interrupt)
	defer stop()
	var previous string
	var err error
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return probeResult{}, ctx.Err()
			case <-time.After(time.Second):
			}
		}
		var result probeResult
		result, err = s.probe(ctx, payload, guestEnv, guestRuntime)
		if ctx.Err() != nil {
			return probeResult{}, ctx.Err()
		}
		if err == nil && (result.writable == want || result.writable == previous) {
			return result, nil
		}
		previous = result.writable
	}
	if err == nil {
		err = errors.New("guest replies did not confirm a consistent mount state")
	}
	s.warnf("Error: %s '%s': %v. Check the shared directory and guest connection, then retry.", vm.DirectoryProbeFailure, s.name, err)
	return probeResult{}, errStop
}

// If the host directory moved while handing stdin to SSH, withdraw the
// marker before EOF lets the guest publish the staged env. Check again
// after SSH returns, before the caller acts on the result.
type probeInput struct {
	io.Reader
	root  *os.Root
	token string
}

func (p probeInput) current() bool {
	if p.root == nil {
		return true
	}
	original, _ := p.root.Stat(".")
	current, _ := os.Stat(p.root.Name())
	return os.SameFile(original, current)
}

func (p probeInput) Read(b []byte) (int, error) {
	n, err := p.Reader.Read(b)
	if err == io.EOF && !p.current() {
		_ = p.root.Remove(p.token) // deferred cleanup also retries and reports errors
	}
	return n, err
}

// probe pushes the env and checks the project share, in one round trip:
//   - writes ~/.agent-vm.env in the VM (mode 600, sourced by its ~/.zshenv):
//     payload, then the project's env, read by the VM, CRs dropped; empty
//     too, so env removed on the host goes;
//   - says whether the project's runtime script is there;
//   - writes into the project, a real write removed at once, not `test -w`:
//     after a mode change the guest's fstab still shows the old one;
//   - "lost" when the share is not mounted (sshfs died, or never mounted),
//     where the VM writes on its own disk: the guest does not see the file
//     put in the project just before. Not for a scratch VM, which shares
//     nothing.
func (s *start) probe(ctx context.Context, payload, guestEnv, guestRuntime string) (probeResult, error) {
	token := ""
	var root *os.Root
	if !s.opts.Scratch {
		t := fmt.Sprintf(".agent-vm-probe.%d.%d", os.Getpid(), rand.IntN(1e9))
		path, open, remove := filepath.Join(s.dir, t), os.OpenFile, os.Remove
		if !s.opts.Repair {
			// A running guest can still serve a renamed directory. Bind
			// cleanup to it. Explicit repair keeps its best-effort marker.
			var err error
			root, err = os.OpenRoot(s.dir)
			if err != nil {
				return probeResult{}, err
			}
			defer root.Close()
			path, open, remove = t, root.OpenFile, root.Remove
		}
		// Never through something already there.
		if f, err := open(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644); err == nil {
			f.Close()
			token = t
			defer func() {
				if err := remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
					s.warnf("Warning: could not remove the host share marker %s: %v", t, err)
				}
			}()
		} else if !s.opts.Repair {
			// A guest write alone might be on a different share at this path.
			return probeResult{}, fmt.Errorf("could not create a marker in the host directory: %w", err)
		}
	}
	in := ""
	if payload != "" {
		in = payload + "\n"
	}
	var out strings.Builder
	b, err := s.backend()
	if err != nil {
		return probeResult{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	input := probeInput{Reader: strings.NewReader(in), root: root, token: token}
	code, err := b.Shell(ctx, s.name, vm.ShellOpts{
		Args:  []string{"sh", "-c", probeScript, "sh", paths.Guest(s.dir), guestEnv, guestRuntime, token},
		Stdin: input, Stdout: &out, Stderr: io.Discard,
	})
	if ctx.Err() != nil {
		return probeResult{}, ctx.Err()
	}
	if err != nil {
		return probeResult{}, err
	}
	if code != 0 {
		return probeResult{}, fmt.Errorf("guest probe exited with status %d", code)
	}
	if !input.current() {
		return probeResult{}, errors.New("could not confirm the same host directory after the probe")
	}
	lines := strings.Split(strings.TrimSpace(strings.ReplaceAll(out.String(), "\r\n", "\n")), "\n")
	r := probeResult{runtimeFound: slices.Contains(lines, "runtime-found")}
	switch lines[len(lines)-1] {
	case "probe-missing":
		return probeResult{writable: "lost"}, nil
	case "probe-writable":
		r.writable = "true"
	case "probe-not-writable":
		r.writable = "false"
	default:
		return probeResult{}, errors.New("guest probe did not return a complete result")
	}
	if token != "" && !slices.Contains(lines, "share-ok") {
		r.writable = "lost"
	}
	if !slices.Contains(lines, "env-ok") {
		return probeResult{}, errors.New("guest did not confirm the env update")
	}
	if slices.Contains(lines, "project-env-unreadable") {
		s.warnf("Warning: could not read the project env file in VM '%s'. Using only the shared env.", s.name)
	}
	return r, nil
}
