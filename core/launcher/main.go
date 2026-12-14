// The launcher is the trust root of a local, user-controlled installation.
// It verifies the project-selected lock's artifacts before starting Node.
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

type lock struct {
	SchemaVersion int               `json:"schemaVersion"`
	Release       string            `json:"release"`
	Manifest      string            `json:"manifest"`
	Artifacts     map[string]string `json:"artifacts"`
	Generation    *struct {
		Blueprint string `json:"blueprint"`
		ID        string `json:"id"`
	} `json:"generation"`
}

type manifest struct {
	UpdateVersion   int               `json:"updateVersion"`
	SchemaVersion   int               `json:"schemaVersion"`
	ProtocolVersion int               `json:"protocolVersion"`
	Release         string            `json:"release"`
	Platform        string            `json:"platform"`
	NodeVersion     string            `json:"nodeVersion"`
	Artifacts       map[string]string `json:"artifacts"`
}

var digestPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)
var artifactPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]*$`)
var releasePattern = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$`)

func openRegular(path string) (*os.File, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("expected a regular file")
	}
	return os.Open(path)
}

func readJSON(path string, value any) error {
	file, err := openRegular(path)
	if err != nil {
		return err
	}
	defer file.Close()
	decoder := json.NewDecoder(io.LimitReader(file, 1<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(value); err != nil {
		return err
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return errors.New("invalid trailing JSON data")
	}
	return nil
}

func verify(path string, digest string) error {
	if !digestPattern.MatchString(digest) {
		return errors.New("invalid digest")
	}
	file, err := openRegular(path)
	if err != nil {
		return err
	}
	defer file.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return err
	}
	if digest != hex.EncodeToString(hash.Sum(nil)) {
		return errors.New("digest mismatch")
	}
	return nil
}

func launch() error {
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	executable, err = filepath.EvalSymlinks(executable)
	if err != nil {
		return err
	}
	root := filepath.Dir(executable)
	var pin lock
	var release manifest
	if err := readJSON(filepath.Join(root, "helm.lock.json"), &pin); err != nil {
		return fmt.Errorf("lock: %w", err)
	}
	if pin.SchemaVersion != 1 || !releasePattern.MatchString(pin.Release) {
		return errors.New("unsupported lock")
	}
	if pin.Generation != nil {
		expected := sha256.Sum256([]byte(pin.Manifest + ":" + pin.Generation.Blueprint))
		if !digestPattern.MatchString(pin.Generation.Blueprint) || pin.Generation.ID != hex.EncodeToString(expected[:]) {
			return errors.New("invalid generation identity")
		}
	}
	manifestPath := filepath.Join(root, "release.json")
	if err := verify(manifestPath, pin.Manifest); err != nil {
		return fmt.Errorf("manifest: %w", err)
	}
	if err := readJSON(manifestPath, &release); err != nil {
		return fmt.Errorf("manifest: %w", err)
	}
	if release.SchemaVersion != 1 || release.ProtocolVersion != 1 || release.Release != pin.Release ||
		release.Platform != runtime.GOOS+"/"+runtime.GOARCH || release.NodeVersion == "" ||
		len(release.Artifacts) != len(pin.Artifacts) {
		return errors.New("incompatible release")
	}
	node := "node"
	if runtime.GOOS == "windows" {
		node += ".exe"
	}
	const entry = "runtime.cjs"
	if pin.Artifacts[node] == "" || pin.Artifacts[entry] == "" {
		return errors.New("missing runtime artifacts")
	}
	for name, digest := range pin.Artifacts {
		if !artifactPattern.MatchString(name) || release.Artifacts[name] != digest {
			return errors.New("invalid artifact declaration")
		}
		if err := verify(filepath.Join(root, name), digest); err != nil {
			return fmt.Errorf("artifact %s: %w", name, err)
		}
	}

	command := exec.Command(filepath.Join(root, node), append([]string{filepath.Join(root, entry)}, os.Args[1:]...)...)
	command.Stdin, command.Stdout, command.Stderr = os.Stdin, os.Stdout, os.Stderr
	command.Env = []string{}
	for _, variable := range os.Environ() {
		key, _, _ := strings.Cut(variable, "=")
		key = strings.ToUpper(key)
		if !strings.HasPrefix(key, "NODE_") && !strings.HasPrefix(key, "DYLD_") && !strings.HasPrefix(key, "LD_") &&
			!strings.HasPrefix(key, "HELM_VERIFIED_BUNDLE_") {
			command.Env = append(command.Env, variable)
		}
	}
	command.Env = append(command.Env,
		"HELM_VERIFIED_BUNDLE_ROOT="+root,
		"HELM_VERIFIED_BUNDLE_RELEASE="+pin.Release,
		"HELM_VERIFIED_BUNDLE_MANIFEST="+pin.Manifest,
	)
	return command.Run()
}

func main() {
	if err := launch(); err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			os.Exit(exit.ExitCode())
		}
		fmt.Fprintln(os.Stderr, "helm-project:", err)
		os.Exit(2)
	}
}
