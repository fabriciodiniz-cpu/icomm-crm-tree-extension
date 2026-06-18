# Sobe um servidor HTTP local na porta 8765 para o Tableau Desktop carregar a viz extension.
# Uso: clique direito > Run with PowerShell, ou execute "powershell -ExecutionPolicy Bypass -File serve-local.ps1"
$ErrorActionPreference = "Stop"
$folder = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $folder
Write-Host "Servindo $folder em http://localhost:8765/index.html"
Write-Host "No Tableau Desktop, adicione a extension com manifest.trex (LOCAL)"
Write-Host "Pressione Ctrl+C para encerrar."
python -m http.server 8765
