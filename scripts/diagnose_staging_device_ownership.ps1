<#
.SYNOPSIS
  Read-only diagnostic check for WSG-000001 ownership & hardware claim status
  on STAGING (nygtmrtanrdczvaponvf). NEVER prints secrets or touches production.
#>
param(
  [string]$ProjectRef = "nygtmrtanrdczvaponvf",
  [string]$PoolerHost = "aws-0-eu-west-1.pooler.supabase.com",
  [string]$DeviceId = "WSG-000001"
)

$ErrorActionPreference = "Stop"
if ($ProjectRef -eq "xobasrolmpmvrnjcikcq") {
  throw "SAFETY BLOCK: Production project xobasrolmpmvrnjcikcq is strictly forbidden."
}

$psqlCmd = Get-Command psql -ErrorAction SilentlyContinue
if (-not $psqlCmd) {
  $pgBin = Get-ChildItem "C:\Program Files\PostgreSQL\*\bin\psql.exe" -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending | Select-Object -First 1
  if ($pgBin) { $psqlExe = $pgBin.FullName } else { throw "psql is not installed." }
} else { $psqlExe = $psqlCmd.Source }

$secPass = Read-Host "Enter STAGING Postgres password for $ProjectRef" -AsSecureString
$plainPass = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secPass))
$encodedPass = [System.Uri]::EscapeDataString($plainPass)
$dbUrl = "postgresql://postgres.${ProjectRef}:${encodedPass}@${PoolerHost}:5432/postgres?sslmode=require"
Remove-Variable secPass,plainPass,encodedPass

$escDev = $DeviceId.Replace("'", "''")
$diagSql = @"
SELECT '$ProjectRef' AS staging_project_ref, current_database() AS db_name;
SELECT id AS user_id, email, email_confirmed_at FROM auth.users ORDER BY created_at DESC LIMIT 10;
SELECT id AS device_id, owner_user_id, name, device_name, last_seen FROM public.devices WHERE id = '$escDev';
SELECT serial_number, device_id, hardware_claim_enabled, (length(provisioned_token_sha256) = 64) AS has_hash, claimed_device_id, activated_at FROM public.manufacturing_device_registry WHERE device_id = '$escDev';
SELECT device_id, owner_user_id, token_version, last_rotated_at FROM public.device_secrets WHERE device_id = '$escDev';
"@

& $psqlExe $dbUrl -v ON_ERROR_STOP=1 -c $diagSql
Remove-Variable dbUrl,diagSql
