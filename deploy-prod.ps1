param(
    [string]$Server = 'root@188.245.31.241',
    [string]$RemotePath = '/opt/meddoc/meddoc-main'
)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if ($RemotePath -notmatch '^/[A-Za-z0-9/_-]+$') { throw 'Invalid remote path' }
$revision = git rev-parse --short HEAD
if ($LASTEXITCODE -ne 0) { throw 'Cannot read Git revision' }
if (git status --porcelain --untracked-files=no) { throw 'Commit tracked changes before deploying.' }
New-Item -ItemType Directory -Force -Path '.deploy' | Out-Null
$archive = Join-Path $PSScriptRoot ".deploy/release-$revision.tar.gz"
git archive --format=tar.gz --output=$archive HEAD
if ($LASTEXITCODE -ne 0) { throw 'Cannot package release' }
$remoteArchive = "/tmp/meddoc-release-$revision.tar.gz"
$remoteHelper = "/tmp/meddoc-deploy-$revision.sh"
try {
    scp $archive "${Server}:$remoteArchive"
    if ($LASTEXITCODE -ne 0) { throw 'Upload failed' }
    scp 'scripts/deploy-hetzner.sh' "${Server}:$remoteHelper"
    if ($LASTEXITCODE -ne 0) { throw 'Deployment helper upload failed' }
    ssh $Server "bash '$remoteHelper' '$RemotePath' '$remoteArchive' '$revision'"
    if ($LASTEXITCODE -ne 0) { throw 'Deployment failed; inspect the output above.' }
} finally {
    ssh $Server "rm -f -- '$remoteArchive' '$remoteHelper'"
}
