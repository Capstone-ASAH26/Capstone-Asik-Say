param([string]$Scope)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$project = 'asiksay-stok-api'
if (-not $Scope -and (Test-Path .vercel\project.json)) {
  $Scope = (Get-Content .vercel\project.json -Raw | ConvertFrom-Json).orgId
}
if (-not $Scope) { throw 'Isi -Scope dengan nama team Vercel (lihat: vercel teams ls).' }

node -e "const fs=require('fs');fs.writeFileSync('src/openapi-spec.js','export default '+JSON.stringify(fs.readFileSync('../docs/openapi.yaml','utf8'))+';\n')"
if (-not (Test-Path src\openapi-spec.js)) { throw 'Gagal membuat src/openapi-spec.js' }

vercel.cmd link --yes --scope $scope --project $project
if (-not (Test-Path .vercel\project.json)) { throw 'Link project gagal.' }

$envFile = @{}
Get-Content .env | ForEach-Object {
  if ($_ -match '^\s*([A-Z_]+)\s*=\s*(.*)$') { $envFile[$matches[1]] = $matches[2].Trim() }
}
$values = [ordered]@{
  DATABASE_URL = $envFile['DATABASE_URL']
  JWT_SECRET   = $envFile['JWT_SECRET']
  CORS_ORIGIN  = '*'
}

$tmp = Join-Path $env:TEMP 'vercel-env-value.txt'
foreach ($name in $values.Keys) {
  if (-not $values[$name]) { throw "$name kosong di .env" }
  [IO.File]::WriteAllText($tmp, $values[$name])
  cmd /c "vercel.cmd env add $name --environment production --force --sensitive --yes < `"$tmp`""
  if ($LASTEXITCODE -ne 0) { Remove-Item $tmp -Force; throw "Gagal isi env $name" }
  Write-Host "env $name terisi (panjang $($values[$name].Length))"
}
Remove-Item $tmp -Force

vercel.cmd env ls --environment production
vercel.cmd deploy --prod --yes
