// Package buildinfo holds what the build stamps into the binary.
package buildinfo

// Revision is the git commit the binary was built from, set by the Dockerfile
// with -ldflags -X from its REVISION build argument. Empty in a local build.
// /health reports it, so the end-to-end tests can wait until a PR preview runs
// the commit they're testing.
var Revision string
