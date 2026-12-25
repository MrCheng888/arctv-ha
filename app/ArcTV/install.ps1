# Сборка и установка приложения на телевизор.
# Запуск из папки проекта:  powershell -ExecutionPolicy Bypass -File install.ps1
# ---- настройки ----
$TV_IP    = '192.168.1.53'
$TV_NAME  = 'UE32M5500'
$CERT     = 'White'
# Папка Tizen Studio: первая найденная из списка (ноутбук, десктоп). Можно дописать свою.
$TIZEN_DIRS = @('C:\tizen-studio', 'X:\Tizen\tizen-studio')
$APP_ID   = 'ArcTVPlay1.ArcTV'
# -------------------
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$TIZEN = $TIZEN_DIRS | Where-Object { Test-Path (Join-Path $_ 'tools\ide\bin\tizen.bat') } | Select-Object -First 1
if (-not $TIZEN) { Write-Host ('Tizen Studio не найдена в: ' + ($TIZEN_DIRS -join ', ')) -ForegroundColor Red; exit 1 }
Write-Host ('Tizen Studio: ' + $TIZEN)
if (-not (Test-Path 'js\config.js')) { Write-Host 'Нет файла js\config.js — положите его в папку js.' -ForegroundColor Red; exit 1 }
$sdb   = Join-Path $TIZEN 'tools\sdb.exe'
$tizen = Join-Path $TIZEN 'tools\ide\bin\tizen.bat'
& $sdb connect $TV_IP
& $tizen build-web -- .
# файлы, которые на телевизоре не нужны
Remove-Item .buildResult\install.ps1, .buildResult\README.txt, .buildResult\config.example.js, .buildResult\*.md -ErrorAction SilentlyContinue
& $tizen package -t wgt -s $CERT -- .buildResult
# Tizen называет пакет по имени приложения (кириллица) — переименовываем в ArcTV.wgt
$wgt = Get-ChildItem .buildResult\*.wgt | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $wgt) { Write-Host 'Пакет .wgt не создан, смотрите ошибки выше.' -ForegroundColor Red; exit 1 }
if ($wgt.Name -ne 'ArcTV.wgt') { Move-Item $wgt.FullName .buildResult\ArcTV.wgt -Force }
& $tizen install -n ArcTV.wgt -t $TV_NAME -- .buildResult
& $tizen run -p $APP_ID -t $TV_NAME
