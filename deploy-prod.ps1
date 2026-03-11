$ErrorActionPreference = "Stop"

$server = "root@94.130.72.107"
$remotePath = "/opt/meddoc"
$baseUrl = "https://acikveuzaktan.com"
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$logDir = "deploy-logs"
$logFile = Join-Path $logDir "deploy-prod-$timestamp.log"
$backupRoot = "$remotePath/.deploy-backups/$timestamp"
$rollbackNeeded = $false

New-Item -ItemType Directory -Force -Path $logDir | Out-Null
Start-Transcript -Path $logFile -Force | Out-Null

function Invoke-Step {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Message,
        [Parameter(Mandatory = $true)]
        [scriptblock]$Action
    )

    Write-Host $Message -ForegroundColor Cyan
    & $Action
}

function Invoke-Remote {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Command
    )

    ssh $server $Command
    if ($LASTEXITCODE -ne 0) {
        throw "Uzak komut basarisiz: $Command"
    }
}

function Test-Url {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Url,
        [string]$ContainsText
    )

    try {
        $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 30
    }
    catch {
        throw "Istek basarisiz: $Url - $($_.Exception.Message)"
    }

    if ($response.StatusCode -lt 200 -or $response.StatusCode -ge 400) {
        throw "Beklenmeyen durum kodu: $($response.StatusCode) - $Url"
    }

    if ($ContainsText -and ($response.Content -notmatch [regex]::Escape($ContainsText))) {
        throw "Beklenen icerik bulunamadi: '$ContainsText' - $Url"
    }

    Write-Host "OK: $Url" -ForegroundColor Green
}

$files = @(
    @{ local = "public\login.html"; remote = "$remotePath/public/login.html" },
    @{ local = "public\register.html"; remote = "$remotePath/public/register.html" },
    @{ local = "public\index.html"; remote = "$remotePath/public/index.html" },
    @{ local = "public\about.html"; remote = "$remotePath/public/about.html" },
    @{ local = "public\distance-selling.html"; remote = "$remotePath/public/distance-selling.html" },
    @{ local = "admin-panel\src\pages\Scraper.jsx"; remote = "$remotePath/admin-panel/src/pages/Scraper.jsx" },
    @{ local = "public\admin\index.html"; remote = "$remotePath/public/admin/index.html" },
    @{ local = "public\admin\assets\index-iFScmR68.js"; remote = "$remotePath/public/admin/assets/index-iFScmR68.js" },
    @{ local = "public\admin\assets\index-CdCGamty.css"; remote = "$remotePath/public/admin/assets/index-CdCGamty.css" }
)

try {
    Invoke-Step "Sunucuda rollback yedegi hazirlaniyor..." {
        Invoke-Remote "mkdir -p $backupRoot"
        foreach ($file in $files) {
            $remoteFile = $file.remote
            $relativeRemoteFile = $remoteFile.Substring($remotePath.Length + 1)
            $backupFile = "$backupRoot/$relativeRemoteFile"
            $backupDir = "$backupRoot/$($relativeRemoteFile.Substring(0, $relativeRemoteFile.LastIndexOf('/')))"
            Invoke-Remote "mkdir -p $backupDir"
            Invoke-Remote "if [ -f '$remoteFile' ]; then cp '$remoteFile' '$backupFile'; fi"
        }
        $rollbackNeeded = $true
    }

    Invoke-Step "Dosyalar sunucuya aktariliyor..." {
        foreach ($file in $files) {
            Write-Host "Kopyalaniyor: $($file.local)" -ForegroundColor Yellow
            scp $file.local "${server}:$($file.remote)"
            if ($LASTEXITCODE -ne 0) {
                throw "Kopyalama basarisiz: $($file.local)"
            }
        }
    }

    Invoke-Step "Eski admin asset dosyalari siliniyor..." {
        Invoke-Remote "cd $remotePath && rm -f public/admin/assets/index-CCE9QXg-.js public/admin/assets/index-D2d4a24B.css"
    }

    Invoke-Step "Docker build basliyor..." {
        Invoke-Remote "cd $remotePath && docker compose -f docker-compose.prod.yml build"
    }

    Invoke-Step "Migration calistiriliyor..." {
        Invoke-Remote "cd $remotePath && docker compose -f docker-compose.prod.yml run --rm app npm run migrate"
    }

    Invoke-Step "Container'lar yeniden ayaga kaldiriliyor..." {
        Invoke-Remote "cd $remotePath && docker compose -f docker-compose.prod.yml up -d app cron caddy"
    }

    Write-Host "Servislerin toparlanmasi bekleniyor..." -ForegroundColor Cyan
    Start-Sleep -Seconds 8

    Invoke-Step "Health check yapiliyor..." {
        Test-Url -Url "$baseUrl/healthz"
        Test-Url -Url "$baseUrl/readyz"
    }

    Invoke-Step "Temel sayfa kontrolleri yapiliyor..." {
        Test-Url -Url "$baseUrl/admin/scraper" -ContainsText "Veri Cekme"
        Test-Url -Url "$baseUrl/login.html" -ContainsText "Yardima ihtiyacin mi var?"
        Test-Url -Url "$baseUrl/register.html" -ContainsText "Yardima ihtiyacin mi var?"
    }

    Write-Host "Deploy tamamlandi." -ForegroundColor Green
    Write-Host "Kontrol edildi:" -ForegroundColor Green
    Write-Host "$baseUrl/healthz"
    Write-Host "$baseUrl/readyz"
    Write-Host "$baseUrl/admin/scraper"
    Write-Host "$baseUrl/login.html"
    Write-Host "$baseUrl/register.html"
    Write-Host "Log dosyasi: $logFile" -ForegroundColor Green
}
catch {
    Write-Host "Deploy hatasi: $($_.Exception.Message)" -ForegroundColor Red

    if ($rollbackNeeded) {
        Write-Host "Rollback baslatiliyor..." -ForegroundColor Yellow
        foreach ($file in $files) {
            $remoteFile = $file.remote
            $backupFile = "$backupRoot/$($remoteFile.Substring($remotePath.Length + 1))"
            Invoke-Remote "if [ -f '$backupFile' ]; then cp '$backupFile' '$remoteFile'; fi"
        }

        Invoke-Remote "cd $remotePath && docker compose -f docker-compose.prod.yml up -d app cron caddy"
        Write-Host "Rollback tamamlandi." -ForegroundColor Yellow
    }

    Write-Host "Log dosyasi: $logFile" -ForegroundColor Yellow
    throw
}
finally {
    Stop-Transcript | Out-Null
}
