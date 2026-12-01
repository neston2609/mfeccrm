$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
if (!(Test-Path '.env')) { Copy-Item '.env.example' '.env'; Write-Host 'Created .env from template. Replace template secrets before use.' }
if (Select-String -Path '.env' -Pattern '^CRM_ADMIN_PASSWORD=Change-this' -Quiet) { throw 'Set a unique CRM_ADMIN_PASSWORD of at least 14 characters in .env before setup.' }
New-Item -ItemType Directory -Force 'data','storage','logs' | Out-Null
npm install
npm run db:generate
npm run db:migrate
npm run db:seed
Write-Host 'MFEC CRM setup complete. Run scripts/start.ps1.'
