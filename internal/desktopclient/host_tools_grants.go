package desktopclient

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/Lee-xeo/Claude-Cage/internal/durable"
	"github.com/Lee-xeo/Claude-Cage/internal/host"
)

// HostGrants remembers what the user allowed for good: a plugin's tools, or
// commands in a project. A grant lasts until the user takes it back, the
// plugin is removed, or the plugin comes to declare a permission it did not
// have when the user agreed.
type HostGrants struct {
	Path string
}

type hostGrant struct {
	// Permissions are those the plugin declared when the user agreed.
	Permissions []string  `json:"permissions,omitempty"`
	Granted     time.Time `json:"granted"`
}

const (
	HostGrantPlugin  = "plugin:"
	HostGrantProject = "project:"
	// A plugin shared with a remote host is agreed to separately from its use
	// by the assistant on this computer: neither answer stands for the other.
	hostGrantRemotePlugin = "remote-plugin:"
)

// Readers need no write access. A failed read grants nothing, but writers
// must distinguish that failure from an empty store.
func (g *HostGrants) load() (map[string]hostGrant, error) {
	data, err := os.ReadFile(g.Path)
	if os.IsNotExist(err) {
		// A missing symlink target does not mean the record is absent.
		if _, statErr := os.Lstat(g.Path); os.IsNotExist(statErr) {
			return map[string]hostGrant{}, nil
		}
	}
	if err != nil {
		return nil, err
	}
	var file struct {
		Grants map[string]hostGrant `json:"grants"`
	}
	if json.Unmarshal(data, &file) != nil || file.Grants == nil {
		return nil, errors.New("插件授权记录格式无效，请检查 host-grants.json")
	}
	return file.Grants, nil
}

// The workbench and the desktop bridge can run in separate processes.
// Lock a stable sibling across the entire update. WritePrivate replaces
// the grants file, so locking that file would leave the next copy unlocked.
func (g *HostGrants) update(change func(map[string]hostGrant) bool) error {
	if err := host.EnsurePrivateDir(filepath.Dir(g.Path)); err != nil {
		return err
	}
	lock, err := openControlLockFile(g.Path+".lock", os.O_CREATE|os.O_RDWR)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := WaitForControllerProbe(func() error { return LockController(lock) }, ControllerLockContended); err != nil {
		return err
	}
	defer UnlockController(lock)

	grants, err := g.load()
	if err != nil {
		return err
	}
	if !change(grants) {
		return nil
	}
	return writePrivate(g.Path, struct {
		Version int                  `json:"version"`
		Grants  map[string]hostGrant `json:"grants"`
	}{1, grants}, durable.ReplaceLockedRecord)
}

// Allowed reports whether key was granted and still covers permissions.
func (g *HostGrants) Allowed(key string, permissions []string) bool {
	grants, _ := g.load()
	grant, found := grants[key]
	if !found {
		return false
	}
	for _, permission := range permissions {
		if !slices.Contains(grant.Permissions, permission) {
			return false
		}
	}
	return true
}

func (g *HostGrants) Grant(key string, permissions []string) error {
	return g.update(func(grants map[string]hostGrant) bool {
		grants[key] = hostGrant{Permissions: slices.Clone(permissions), Granted: time.Now().UTC().Truncate(time.Second)}
		return true
	})
}

// Revoke takes back the grant for key.
func (g *HostGrants) Revoke(key string) error {
	return g.remove(func(name string) bool { return name == key })
}

// RevokePlugin takes back every grant for a plugin, local and remote.
func (g *HostGrants) RevokePlugin(name string) error {
	return g.remove(func(key string) bool { return key == HostGrantPlugin+name || key == hostGrantRemotePlugin+name })
}

// RevokeProjects takes back every project's grant for commands.
func (g *HostGrants) RevokeProjects() error {
	return g.remove(func(name string) bool { return strings.HasPrefix(name, HostGrantProject) })
}

func (g *HostGrants) remove(match func(string) bool) error {
	return g.update(func(grants map[string]hostGrant) bool {
		changed := false
		for name := range grants {
			if match(name) {
				delete(grants, name)
				changed = true
			}
		}
		return changed
	})
}

// Projects are the folders in which commands are always allowed.
func (g *HostGrants) Projects() []string {
	grants, _ := g.load()
	projects := []string{}
	for name := range grants {
		if project, found := strings.CutPrefix(name, HostGrantProject); found {
			projects = append(projects, project)
		}
	}
	sort.Strings(projects)
	return projects
}
