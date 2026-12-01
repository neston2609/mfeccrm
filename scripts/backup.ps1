param([string]$Destination = '.\backups')
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$envPath = Join-Path (Get-Location) '.env'
if (!(Test-Path $envPath)) { throw 'Missing .env' }
$url = (Get-Content $envPath | Where-Object { $_ -match '^DATABASE_URL=' } | Select-Object -First 1) -replace '^DATABASE_URL=', ''
if (!$url.StartsWith('file:')) { throw 'This starter backup script supports SQLite file databases only. Use pg_dump for PostgreSQL.' }
$dbPath = $url.Substring(5) -replace '/', '\'
$db = [System.IO.Path]::GetFullPath((Join-Path (Get-Location) "prisma\$dbPath"))
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$target = Join-Path $Destination $stamp
New-Item -ItemType Directory -Force $target | Out-Null
if (!(Test-Path $db)) { throw "SQLite database not found: $db" }
Copy-Item $db (Join-Path $target 'crm.db')
if (Test-Path 'storage') { Copy-Item 'storage' (Join-Path $target 'storage') -Recurse }
Write-Host "Backup written to $target. For a live SQLite backup, stop API and worker first."
