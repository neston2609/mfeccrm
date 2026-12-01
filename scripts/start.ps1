$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
if (!(Test-Path '.env')) { throw 'Missing .env. Run scripts/setup.ps1 first.' }
npm run dev
