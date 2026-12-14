package publish

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
)

// ErrNotFound is what Storage.Get returns for a key that holds nothing.
var ErrNotFound = errors.New("object not found")

// ObjectMeta is what an object is served with.
type ObjectMeta struct {
	ContentType  string
	CacheControl string
}

// Storage is where snapshots are published: an S3-compatible bucket, or a
// directory for tests and a local preview. Keys are slash-separated paths
// relative to the published site's root ("latest.json", "snap/<id>/v1/...").
//
// Put of one object must be atomic: a reader sees the old object or the new
// one, never part of either. Delete of a key that holds nothing succeeds.
type Storage interface {
	Put(ctx context.Context, key string, body []byte, meta ObjectMeta) error
	// Get returns ErrNotFound (possibly wrapped) when the key holds nothing.
	Get(ctx context.Context, key string) ([]byte, error)
	Delete(ctx context.Context, key string) error
	// List returns the keys that start with prefix, sorted. Listing a bucket
	// costs a write-class operation, so the publisher only lists the small
	// manifests/ prefix.
	List(ctx context.Context, prefix string) ([]string, error)
}

// FileStorage keeps objects as files under a directory, laid out as a static
// site would serve them.
type FileStorage struct {
	root string
}

// NewFileStorage stores objects under dir, creating it if need be.
func NewFileStorage(dir string) (*FileStorage, error) {
	root, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(root, 0o755); err != nil {
		return nil, fmt.Errorf("creating %s: %w", root, err)
	}
	return &FileStorage{root: root}, nil
}

// Root is the directory the objects are kept in.
func (s *FileStorage) Root() string { return s.root }

// checkKey refuses a key that would escape the root or isn't in its plainest form.
func checkKey(key string) error {
	if key == "" || strings.HasPrefix(key, "/") || strings.Contains(key, `\`) || path.Clean(key) != key || key == "." || key == ".." || strings.HasPrefix(key, "../") {
		return fmt.Errorf("invalid object key %q", key)
	}
	return nil
}

func (s *FileStorage) file(key string) (string, error) {
	if err := checkKey(key); err != nil {
		return "", err
	}
	return filepath.Join(s.root, filepath.FromSlash(key)), nil
}

// Put writes the object to a temporary file and renames it into place, so a
// reader never sees a partly written one.
func (s *FileStorage) Put(_ context.Context, key string, body []byte, _ ObjectMeta) error {
	name, err := s.file(key)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(name), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(name), ".put-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	if _, err := tmp.Write(body); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(0o644); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), name)
}

func (s *FileStorage) Get(_ context.Context, key string) ([]byte, error) {
	name, err := s.file(key)
	if err != nil {
		return nil, err
	}
	b, err := os.ReadFile(name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, fmt.Errorf("%s: %w", key, ErrNotFound)
	}
	return b, err
}

// Delete removes the object, then any directories it leaves empty.
func (s *FileStorage) Delete(_ context.Context, key string) error {
	name, err := s.file(key)
	if err != nil {
		return err
	}
	if err := os.Remove(name); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	for dir := filepath.Dir(name); dir != s.root && strings.HasPrefix(dir, s.root); dir = filepath.Dir(dir) {
		if os.Remove(dir) != nil { // not empty, or already gone
			break
		}
	}
	return nil
}

func (s *FileStorage) List(_ context.Context, prefix string) ([]string, error) {
	var keys []string
	err := filepath.WalkDir(s.root, func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || strings.HasPrefix(d.Name(), ".put-") {
			return nil
		}
		rel, err := filepath.Rel(s.root, name)
		if err != nil {
			return err
		}
		if key := filepath.ToSlash(rel); strings.HasPrefix(key, prefix) {
			keys = append(keys, key)
		}
		return nil
	})
	sort.Strings(keys)
	return keys, err
}
