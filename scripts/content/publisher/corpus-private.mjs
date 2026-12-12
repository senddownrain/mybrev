import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonical, PublisherError, requireCondition } from './canonical.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));

function assertWindowsAcl(directory) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$target = [System.IO.DirectoryInfo]::new($env:C12B_PRIVATE_ACL_PATH)",
    "$root = $target.Root.FullName",
    "if ($root.StartsWith('\\\\') -or [System.IO.DriveInfo]::new($root).DriveType -ne [System.IO.DriveType]::Fixed) { exit 1 }",
    '$acl = $target.GetAccessControl()',
    "$sid = [System.Security.Principal.SecurityIdentifier]",
    "$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    "$allowed = @($me, 'S-1-5-18', 'S-1-5-32-544')",
    "if (($allowed -notcontains $acl.GetOwner($sid).Value) -or ($acl.GetAccessRules($true, $true, $sid) | Where-Object { $_.AccessControlType -eq 'Allow' -and $allowed -notcontains $_.IdentityReference.Value })) { exit 1 }",
  ].join('\n');
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { env: { ...process.env, C12B_PRIVATE_ACL_PATH: directory }, stdio: 'ignore', timeout: 10000 });
  } catch {
    throw new PublisherError('unsafe-output', 'The private output ACL could not be verified');
  }
}

export function checkPrivateDirectory(path, { repository = repo } = {}) {
  const directory = realpathSync(path);
  const inside = (parent, child) => {
    const sub = relative(parent, child);
    return sub === '' || (!isAbsolute(sub) && sub !== '..' && !sub.startsWith('..' + sep));
  };
  requireCondition(relative(resolve(path), directory) === '' && lstatSync(path).isDirectory()
    && !inside(realpathSync(repository), directory), 'Output must be an existing private directory outside the repository');
  // Detect nested repos and gitfile-backed worktrees without relying on an
  // inherited GIT_DIR or printing external paths.
  for (let ancestor = directory;;) {
    requireCondition(!existsSync(join(ancestor, '.git')), 'The private output cannot be in a Git worktree');
    const parent = resolve(ancestor, '..');
    if (parent === ancestor) break;
    ancestor = parent;
  }
  if (process.platform === 'win32') assertWindowsAcl(directory);
  else {
    const stat = lstatSync(directory);
    requireCondition(stat.uid === process.geteuid() && (stat.mode & 0o077) === 0, 'Private output requires owner-only directory permissions');
  }
  return directory;
}

export function writePrivate(path, bytes) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export const writePrivateJson = (path, value) => writePrivate(path, canonical(value));
