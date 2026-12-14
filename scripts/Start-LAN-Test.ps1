param([switch]$PrepareOnly)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$tools = Join-Path $env:LOCALAPPDATA 'LicenseWorkbenchDemo'
$data = Join-Path $tools 'data'
$bin = Join-Path $tools 'pgsql\bin'
$config = Join-Path $project '.env'
$accounts = Join-Path $tools 'Test-Accounts.txt'
$databasePort = 55432
$webPort = 8787
$database = 'license_workbench_test'
$dbUser = 'license_demo'

function New-TestSecret {
  $generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $bytes = New-Object byte[] 12
    $generator.GetBytes($bytes)
    return [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
  } finally {
    $generator.Dispose()
  }
}

New-Item -ItemType Directory -Path $tools -Force | Out-Null
if (!(Test-Path -LiteralPath (Join-Path $bin 'initdb.exe'))) {
  $archive = Join-Path $tools 'postgresql-18.7-3-windows-x64-binaries.zip'
  $checksum = '94467cc84fef454fd38706fe22596065bf3deab6e45e3514e8aeae5111db6523'
  if (!(Test-Path -LiteralPath $archive) -or (Get-FileHash -LiteralPath $archive).Hash -ne $checksum) {
    Write-Host 'Downloading PostgreSQL runtime. The first setup may take a few minutes.'
    curl.exe --fail --location --silent --show-error --max-time 650 'https://get.enterprisedb.com/postgresql/postgresql-18.7-3-windows-x64-binaries.zip' -o $archive
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL download failed.' }
  }
  if ((Get-FileHash -LiteralPath $archive).Hash -ne $checksum) { throw 'PostgreSQL download checksum mismatch.' }
  tar.exe -xf $archive -C $tools pgsql/bin pgsql/lib pgsql/share
  if ($LASTEXITCODE -ne 0) { throw 'Could not extract PostgreSQL.' }
}

if (!(Test-Path -LiteralPath $config)) {
  if (Test-Path -LiteralPath (Join-Path $data 'PG_VERSION')) {
    throw 'The test database already exists. Restore the original .env before restarting it.'
  }
  @(
    'PGHOST=127.0.0.1'
    "PGPORT=$databasePort"
    "PGUSER=$dbUser"
    "PGDATABASE=$database"
    "PGPASSWORD=$(New-TestSecret)"
    'APP_HOST=0.0.0.0'
    "APP_PORT=$webPort"
    "TEST_PASSWORD_LIN=$(New-TestSecret)"
    "TEST_PASSWORD_CHEN=$(New-TestSecret)"
    "TEST_PASSWORD_XU=$(New-TestSecret)"
    "TEST_PASSWORD_GU=$(New-TestSecret)"
  ) | Set-Content -LiteralPath $config -Encoding ASCII
}

$settings = ConvertFrom-StringData (Get-Content -LiteralPath $config -Raw)
foreach ($passwordKey in @('TEST_PASSWORD_XU', 'TEST_PASSWORD_GU')) {
  if (!$settings.ContainsKey($passwordKey)) {
    $settings[$passwordKey] = New-TestSecret
    @('', "$passwordKey=$($settings[$passwordKey])") | Add-Content -LiteralPath $config -Encoding ASCII
  }
}
@(
  'License Workbench LAN test accounts'
  "Lin Xiao / Applicant: $($settings['TEST_PASSWORD_LIN'])"
  "Chen Yuan / Primary approver: $($settings['TEST_PASSWORD_CHEN'])"
  "Xu Ting / Approver: $($settings['TEST_PASSWORD_XU'])"
  "Gu Ning / Approver: $($settings['TEST_PASSWORD_GU'])"
) | Set-Content -LiteralPath $accounts -Encoding ASCII

if (!(Test-Path -LiteralPath (Join-Path $data 'PG_VERSION'))) {
  $passwordFile = Join-Path $tools 'initdb-password.tmp'
  $settings['PGPASSWORD'] | Set-Content -LiteralPath $passwordFile -Encoding ASCII
  try {
    & (Join-Path $bin 'initdb.exe') -D $data -U $dbUser -A 'scram-sha-256' --pwfile $passwordFile -E UTF8 --locale=C
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL initialization failed.' }
  } finally {
    Remove-Item -LiteralPath $passwordFile -ErrorAction SilentlyContinue
  }
  @(''; "listen_addresses = '127.0.0.1'"; "port = $databasePort"; "timezone = 'Asia/Shanghai'") |
    Add-Content -LiteralPath (Join-Path $data 'postgresql.conf') -Encoding ASCII
}

$pgCtl = Join-Path $bin 'pg_ctl.exe'
& $pgCtl status -D $data | Out-Null
$startedDatabase = $LASTEXITCODE -ne 0
if ($startedDatabase) {
  $pgLog = Join-Path $tools 'postgres.log'
  $pgStart = Start-Process -FilePath $pgCtl -ArgumentList @('start', '-D', ('"{0}"' -f $data),
    '-l', ('"{0}"' -f $pgLog), '-w', '-t', '30') -WindowStyle Hidden -PassThru
  if (!$pgStart.WaitForExit(40000) -or $pgStart.ExitCode -ne 0) {
    throw 'The test database could not start. See postgres.log.'
  }
}

$env:PGPASSWORD = $settings['PGPASSWORD']
try {
  $psql = Join-Path $bin 'psql.exe'
  $exists = & $psql -h 127.0.0.1 -p $databasePort -U $dbUser -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$database'"
  if ($LASTEXITCODE -ne 0) { throw 'Could not connect to the test database.' }
  if ($exists -ne '1') {
    & (Join-Path $bin 'createdb.exe') -h 127.0.0.1 -p $databasePort -U $dbUser $database
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the test database.' }
  }
} finally {
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}

Write-Host "Test account file: $accounts"
if ($PrepareOnly) { exit 0 }

Push-Location -LiteralPath $project
try {
  if (!(Test-Path -LiteralPath 'node_modules\express') -or !(Test-Path -LiteralPath 'node_modules\pg')) {
    npm.cmd ci --no-fund --ignore-scripts
    if ($LASTEXITCODE -ne 0) { throw 'Could not install Node.js dependencies.' }
  }
  Write-Host "On this PC: http://127.0.0.1:$webPort"
  Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.AddressState -eq 'Preferred' -and $_.IPAddress -match '^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)' } |
    ForEach-Object { Write-Host "On the LAN: http://$($_.IPAddress):$webPort" }
  Write-Host 'Keep this window open while testing. Press Ctrl+C to stop.'
  npm.cmd start
  if ($LASTEXITCODE -ne 0) { throw 'The web application did not start.' }
} finally {
  Pop-Location
  if ($startedDatabase) { & $pgCtl stop -D $data -m fast -w -t 20 | Out-Host }
}
