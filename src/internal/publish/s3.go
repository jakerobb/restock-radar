package publish

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

// S3Options say where an S3-compatible bucket is and how to reach it.
type S3Options struct {
	// Endpoint is the service's URL, without the bucket:
	// https://<account-id>.r2.cloudflarestorage.com for Cloudflare R2.
	Endpoint string
	// Region is "auto" for R2.
	Region string
	Bucket string
	// Prefix, when set, is put before every key ("site/"); the published
	// site's root is then that folder of the bucket.
	Prefix          string
	AccessKeyID     string
	SecretAccessKey string
	// Transport replaces the HTTP transport, for tests.
	Transport http.RoundTripper
}

// S3Storage keeps objects in an S3-compatible bucket, addressed path-style
// (https://endpoint/bucket/key), which every such service accepts.
type S3Storage struct {
	client *minio.Client
	bucket string
	prefix string
}

// NewS3Storage returns storage in the given bucket. It makes no request.
func NewS3Storage(o S3Options) (*S3Storage, error) {
	u, err := url.Parse(o.Endpoint)
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") || strings.Trim(u.Path, "/") != "" {
		return nil, fmt.Errorf("endpoint %q isn't an http(s) URL with no path", o.Endpoint)
	}
	client, err := minio.New(u.Host, &minio.Options{
		Creds:        credentials.NewStaticV4(o.AccessKeyID, o.SecretAccessKey, ""),
		Secure:       u.Scheme == "https",
		Region:       o.Region,
		BucketLookup: minio.BucketLookupPath,
		Transport:    o.Transport,
	})
	if err != nil {
		return nil, err
	}
	return &S3Storage{client: client, bucket: o.Bucket, prefix: o.Prefix}, nil
}

func (s *S3Storage) Put(ctx context.Context, key string, body []byte, meta ObjectMeta) error {
	if err := checkKey(key); err != nil {
		return err
	}
	_, err := s.client.PutObject(ctx, s.bucket, s.prefix+key, bytes.NewReader(body), int64(len(body)), minio.PutObjectOptions{
		ContentType:  meta.ContentType,
		CacheControl: meta.CacheControl,
		// Objects are small and whole: one PUT each, never a multipart upload.
		DisableMultipart: true,
	})
	return err
}

func (s *S3Storage) Get(ctx context.Context, key string) ([]byte, error) {
	if err := checkKey(key); err != nil {
		return nil, err
	}
	obj, err := s.client.GetObject(ctx, s.bucket, s.prefix+key, minio.GetObjectOptions{})
	if err != nil {
		return nil, s.notFound(key, err)
	}
	defer func() { _ = obj.Close() }()
	b, err := io.ReadAll(obj)
	if err != nil {
		return nil, s.notFound(key, err)
	}
	return b, nil
}

// notFound turns the service's "no such key" into ErrNotFound.
func (s *S3Storage) notFound(key string, err error) error {
	if minio.ToErrorResponse(err).Code == minio.NoSuchKey {
		return fmt.Errorf("%s: %w", key, ErrNotFound)
	}
	return err
}

func (s *S3Storage) Delete(ctx context.Context, key string) error {
	if err := checkKey(key); err != nil {
		return err
	}
	return s.client.RemoveObject(ctx, s.bucket, s.prefix+key, minio.RemoveObjectOptions{})
}

func (s *S3Storage) List(ctx context.Context, prefix string) ([]string, error) {
	var keys []string
	for obj := range s.client.ListObjects(ctx, s.bucket, minio.ListObjectsOptions{Prefix: s.prefix + prefix, Recursive: true}) {
		if obj.Err != nil {
			return nil, obj.Err
		}
		key, ok := strings.CutPrefix(obj.Key, s.prefix)
		if !ok {
			return nil, errors.New("listing returned " + obj.Key + ", outside the prefix")
		}
		keys = append(keys, key)
	}
	return keys, nil
}
