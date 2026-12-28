# Development entry point

Start with [the development documentation](docs/README.md) and [verification scope](docs/status.md).
Keep private handover notes, machine paths and test evidence in the ignored .handoff/ directory.

- Use Node.js 22+ and `npm test`. The runtime has no npm dependencies.
- Keep official translation catalogs, credentials, application binaries, and
  test profiles outside Git. `.catalogs/` is local and ignored.
- Preserve application data. Default Windows plugin behavior is runtime
  localization of the original app, including MSIX. First-launch setup waits for
  normal exit, backs up developer settings and enables only allowDevTools.
  Never write that setting while any Claude process is running; retain the
  owner/configuration and file-hash checks and keep backups outside the profile.
  Resource patching remains explicit for writable non-MSIX installs, with backups.
  Never change WindowsApps permissions or silently create a copy. Test writes
  only against isolated fixtures/copies unless the user authorizes a live install.
  Copy mode remains an explicit isolated-data testing option.
- Keep the CLI as the single implementation of patching, locking and restore;
  magpie integrations call it rather than implementing a second installer.
- Treat unknown frontend anchors and file/version/hash drift as errors.
- Distinguish Windows real-app tests, magpie source-host tests, unit tests,
  and macOS plans. Do not claim untested platforms or host versions work.
- Do not stop a user's Claude tasks or change signing, OS protections, or
  default shortcuts as part of an ordinary localization test.

These instructions apply to the entire repository.
