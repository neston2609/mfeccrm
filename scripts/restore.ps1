param([Parameter(Mandatory=$true)][string]$BackupPath)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
if (!(Test-Path '.env')) { throw 'Missing .env' }
$url = (Get-Content '.env' | Where-Object { $_ -match '^DATABASE_URL=' } | Select-Object -First 1) -replace '^DATABASE_URL=', ''
if (!$url.StartsWith('file:')) { throw 'Restore script supports SQLite databases only.' }
$dbPath = $url.Substring(5) -replace '/', '\'
$db = [System.IO.Path]::GetFullPath((Join-Path (Get-Location) "prisma\$dbPath"))
$dataDirectory = Split-Path -Parent $db
New-Item -ItemType Directory -Force $dataDirectory | Out-Null
if (!(Test-Path (Join-Path $BackupPath 'crm.db'))) { throw 'Backup folder does not contain crm.db' }
if (Test-Path $db) { Copy-Item $db "$db.before-restore-$(Get-Date -Format yyyyMMddHHmmss)" }
Copy-Item (Join-Path $BackupPath 'crm.db') $db -Force
if (Test-Path (Join-Path $BackupPath 'storage')) { if (Test-Path 'storage') { Rename-Item 'storage' "storage.before-restore-$(Get-Date -Format yyyyMMddHHmmss)" }; Copy-Item (Join-Path $BackupPath 'storage') 'storage' -Recurse }
Write-Host 'Restore copied. Start CRM and validate health before routing users.'
