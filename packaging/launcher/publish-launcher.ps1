param([Parameter(Mandatory=$true)][string]$Directory,[Parameter(Mandatory=$true)][string]$JouzuVersion)
$ErrorActionPreference = 'Stop'
if ($JouzuVersion -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid Jouzu version' }
$repository = $env:GITHUB_REPOSITORY
if ($repository -notmatch '^[\w.-]+/[\w.-]+$') { throw 'Invalid repository' }
# The Windows artifacts belong on the Jouzu version release, beside the npm package, so the
# installer sits on the page a user opens for that release.
$tag = "v$JouzuVersion"
$assetPrefix = "jouzu-win-x64-v$JouzuVersion"
$fullSetup = Join-Path $Directory "$assetPrefix-setup.exe"
$updateSetup = Join-Path $Directory "$assetPrefix-update.exe"
foreach ($file in @($fullSetup,$updateSetup,"$updateSetup.sig","$Directory/build.json","$Directory/source.json")) {
 if (-not (Test-Path -LiteralPath $file)) { throw "Missing release output: $file" }
}
& gh release view $tag --repo $repository *> $null
if ($LASTEXITCODE) { throw "Cannot read release $tag; check the version release before publishing the installer" }
# These assets are replaceable: they are not the registry-verified package, and a broken installer
# is repaired by re-running this workflow rather than by publishing another release.
& gh release upload $tag $fullSetup $updateSetup "$updateSetup.sig" "$Directory/build.json" "$Directory/source.json" --repo $repository --clobber
if ($LASTEXITCODE) { throw 'Installer upload failed; feed unchanged' }
# The download URL is built from the name the release stored, not from the local file name.
$assetNames = & gh release view $tag --repo $repository --json assets --jq '.assets[].name'
if ($LASTEXITCODE) { throw 'Cannot read the published release' }
$assetName = @($assetNames) | Where-Object { $_ -eq "$assetPrefix-update.exe" } | Select-Object -First 1
if (-not $assetName) { throw 'Published update asset not found' }
$url = "https://github.com/$repository/releases/download/$tag/$assetName"
$probe = Join-Path $env:RUNNER_TEMP 'published-update.exe'
Invoke-WebRequest $url -OutFile $probe
if ((Get-FileHash $probe -Algorithm SHA256).Hash -ne (Get-FileHash $updateSetup -Algorithm SHA256).Hash) { throw 'Published update integrity mismatch; feed unchanged' }
# The feed carries the Jouzu version, which is the launcher's own version, and the release's
# section of the Jouzu changelog.
$built = (Get-Content (Join-Path $Directory 'build.json') -Raw | ConvertFrom-Json).launcherVersion
if ($built -ne $JouzuVersion) { throw "The built launcher is $built, not $JouzuVersion; feed unchanged" }
$notes = (& node "$PSScriptRoot/launcher-notes.mjs" (Join-Path $PSScriptRoot '../../CHANGELOG.md') $JouzuVersion) -join "`n"
if ($LASTEXITCODE) { throw 'Missing changelog section for this version; feed unchanged' }
$feed = @{version=$JouzuVersion;notes=$notes;pub_date=[DateTime]::UtcNow.ToString('o');platforms=@{'windows-x86_64'=@{url=$url;signature=(Get-Content "$updateSetup.sig" -Raw).Trim()}}}
$feedFile = Join-Path $Directory 'latest.json'
# The feed is read by a JSON parser on the other side, so it is written without a byte order mark:
# `Set-Content -Encoding utf8` writes one under Windows PowerShell, and a mark makes the feed undecodable.
[IO.File]::WriteAllText($feedFile, ($feed | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding($false)))
& gh release view launcher-update --repo $repository *> $null
if ($LASTEXITCODE) {
 & gh release create launcher-update --repo $repository --target $env:GITHUB_SHA --title 'Jouzu launcher updates' --notes 'Signed launcher update feed.'
 if ($LASTEXITCODE) { throw 'Cannot create update feed release' }
}
& gh release upload launcher-update $feedFile --repo $repository --clobber
if ($LASTEXITCODE) { throw 'Cannot publish update feed' }
