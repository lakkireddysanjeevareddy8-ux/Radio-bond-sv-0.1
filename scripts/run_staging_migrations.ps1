<#
.SYNOPSIS
  Guided, fail-fast staging database migration runner for WSG-01 (ifvbyrsghbbxawvexvoy).
  Stops immediately on any SQL error and verifies resulting tables & RLS policies.
  NEVER commit or pass production credentials.
#>
param(
  [string]$ProjectRef = "nygtmrtanrdczvaponvf",
  [string]$PoolerHost = "aws-0-eu-west-1.pooler.supabase.com"
)

$ErrorActionPreference = "Stop"

if ($ProjectRef -eq "xobasrolmpmvrnjcikcq") {
  throw "SAFETY BLOCK: This script is for STAGING only. Production project xobasrolmpmvrnjcikcq is blocked."
}

$psqlCmd = Get-Command psql -ErrorAction SilentlyContinue
if (-not $psqlCmd) {
  $pgBin = Get-ChildItem "C:\Program Files\PostgreSQL\*\bin\psql.exe" -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending |
    Select-Object -First 1
  if ($pgBin) {
    $psqlExe = $pgBin.FullName
  } else {
    Write-Host "psql is not installed on this workstation." -ForegroundColor Yellow
    Write-Host "Install PostgreSQL 17 CLI via winget:" -ForegroundColor Cyan
    Write-Host "  winget install -e --id PostgreSQL.PostgreSQL.17"
    exit 1
  }
} else {
  $psqlExe = $psqlCmd.Source
}

$secPass = Read-Host "Enter staging Postgres password for $ProjectRef" -AsSecureString
$plainPass = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
  [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secPass)
)
$encodedPass = [System.Uri]::EscapeDataString($plainPass)
$dbUrl = "postgresql://postgres.${ProjectRef}:${encodedPass}@${PoolerHost}:5432/postgres?sslmode=require"
Remove-Variable secPass,plainPass,encodedPass

$orderedFiles = @("supabase/migrations/20260101000000_base_schema_bootstrap.sql")
$orderedFiles += (
  Get-ChildItem -Path "docs/migrations" -Filter "*.sql" |
    Where-Object { $_.Name -notlike "*_rollback.sql" } |
    Sort-Object Name |
    ForEach-Object { $_.FullName }
)

foreach ($file in $orderedFiles) {
  Write-Host "Applying $file ..." -ForegroundColor Cyan
  & $psqlExe $dbUrl -v ON_ERROR_STOP=1 -f $file
  if ($LASTEXITCODE -ne 0) {
    throw "Migration failed at $file (exit $LASTEXITCODE). Stopping immediately."
  }
}

Write-Host "Verifying tables and RLS enforcement..." -ForegroundColor Green
$verifySql = @"
SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
  AND c.relname IN (
    'devices','emergencies','trusted_contacts','device_caregivers',
    'device_caregiver_invitations','email_outbox','emergency_notification_outbox',
    'device_secrets','device_health_history','firmware_releases','manufacturing_device_registry'
  )
ORDER BY c.relname;
"@
& $psqlExe $dbUrl -v ON_ERROR_STOP=1 -c $verifySql
Remove-Variable dbUrl
