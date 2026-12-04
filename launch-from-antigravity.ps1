# Mở AGY Team Console từ shell của Antigravity để app kế thừa ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN
# (cần cho nút "Mở chat Antigravity" và trạng thái runState). Mở bằng double-click thì app vẫn chạy, chỉ thiếu nút đó.
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$exe = Join-Path $here 'dist\AGY Team Console-win32-x64\AGY Team Console.exe'
if (Test-Path $exe) {
  Start-Process -FilePath $exe
} else {
  Push-Location $here
  try { Start-Process -FilePath 'npx.cmd' -ArgumentList 'electron', '.' -WindowStyle Hidden } finally { Pop-Location }
}
if (-not $env:ANTIGRAVITY_LS_ADDRESS) {
  Write-Warning 'Không thấy ANTIGRAVITY_LS_ADDRESS: app sẽ chỉ có chế độ Copy prompt.'
}
