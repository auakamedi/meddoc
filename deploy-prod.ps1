$ErrorActionPreference = "Stop"

$server = "root@94.130.72.107"
$remotePath = "/opt/meddoc"
$baseUrl = "https://xn--akveuzaktan-m9a67g.com"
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
    @{ local = ".env.production"; remote = "$remotePath/.env.production" },
    @{ local = "config.js"; remote = "$remotePath/config.js" },
    @{ local = "server-v2.js"; remote = "$remotePath/server-v2.js" },
    @{ local = "db-v2.js"; remote = "$remotePath/db-v2.js" },
    @{ local = "schema-v2.sql"; remote = "$remotePath/schema-v2.sql" },
    @{ local = "routes\\v2\\compat.js"; remote = "$remotePath/routes/v2/compat.js" },
    @{ local = "scraper\\http-client.js"; remote = "$remotePath/scraper/http-client.js" },
    @{ local = "scraper\\lolonolo-crawler.js"; remote = "$remotePath/scraper/lolonolo-crawler.js" },
    @{ local = "scraper\\normalize.js"; remote = "$remotePath/scraper/normalize.js" },
    @{ local = "scraper\\schemas.js"; remote = "$remotePath/scraper/schemas.js" },
    @{ local = "scraper\\seed-canonicalizer.js"; remote = "$remotePath/scraper/seed-canonicalizer.js" },
    @{ local = "scripts\\run-scraper-import.js"; remote = "$remotePath/scripts/run-scraper-import.js" },
    @{ local = "cron\\subscription.js"; remote = "$remotePath/cron/subscription.js" },
    @{ local = "services\\admin-security.js"; remote = "$remotePath/services/admin-security.js" },
    @{ local = "services\\lemon-squeezy.js"; remote = "$remotePath/services/lemon-squeezy.js" },
    @{ local = "services\\backup.js"; remote = "$remotePath/services/backup.js" },
    @{ local = "public\login.html"; remote = "$remotePath/public/login.html" },
    @{ local = "public\register.html"; remote = "$remotePath/public/register.html" },
    @{ local = "public\index.html"; remote = "$remotePath/public/index.html" },
    @{ local = "public\about.html"; remote = "$remotePath/public/about.html" },
    @{ local = "public\distance-selling.html"; remote = "$remotePath/public/distance-selling.html" },
    @{ local = "public\privacy-policy.html"; remote = "$remotePath/public/privacy-policy.html" },
    @{ local = "public\refund-policy.html"; remote = "$remotePath/public/refund-policy.html" },
    @{ local = "public\js\security-shield.js"; remote = "$remotePath/public/js/security-shield.js" },
    @{ local = "routes\\v2\\admin.js"; remote = "$remotePath/routes/v2/admin.js" },
    @{ local = "admin-panel\src\App.jsx"; remote = "$remotePath/admin-panel/src/App.jsx" },
    @{ local = "admin-panel\src\pages\Dashboard.jsx"; remote = "$remotePath/admin-panel/src/pages/Dashboard.jsx" },
    @{ local = "admin-panel\src\pages\Messages.jsx"; remote = "$remotePath/admin-panel/src/pages/Messages.jsx" },
    @{ local = "admin-panel\src\pages\Scraper.jsx"; remote = "$remotePath/admin-panel/src/pages/Scraper.jsx" },
    @{ local = "admin-panel\src\pages\Settings.jsx"; remote = "$remotePath/admin-panel/src/pages/Settings.jsx" },
    @{ local = "admin-panel\src\pages\Subscriptions.jsx"; remote = "$remotePath/admin-panel/src/pages/Subscriptions.jsx" },
    @{ local = "public\admin\index.html"; remote = "$remotePath/public/admin/index.html" },
    @{ local = "public\admin\assets\index-DgMim8aX.js"; remote = "$remotePath/public/admin/assets/index-DgMim8aX.js" },
    @{ local = "public\admin\assets\index-DAto4IMn.css"; remote = "$remotePath/public/admin/assets/index-DAto4IMn.css" }
)

try {
    Invoke-Step "Sunucuda rollback yedegi hazirlaniyor..." {
        Invoke-Remote "mkdir -p $backupRoot"
        foreach ($file in $files) {
            $remoteFile = $file.remote
            $relativeRemoteFile = $remoteFile.Substring($remotePath.Length + 1)
            $backupFile = "$backupRoot/$relativeRemoteFile"
            $lastSlash = $relativeRemoteFile.LastIndexOf('/')
            if ($lastSlash -ge 0) {
                $backupDir = "$backupRoot/$($relativeRemoteFile.Substring(0, $lastSlash))"
                Invoke-Remote "mkdir -p $backupDir"
            }
            Invoke-Remote "if [ -f '$remoteFile' ]; then cp '$remoteFile' '$backupFile'; fi"
        }
        $rollbackNeeded = $true
    }

    Invoke-Step "Dosyalar sunucuya aktariliyor..." {
        foreach ($file in $files) {
            Write-Host "Kopyalaniyor: $($file.local)" -ForegroundColor Yellow
            $remoteDir = [System.IO.Path]::GetDirectoryName($file.remote).Replace('\', '/')
            if ($remoteDir) {
                Invoke-Remote "mkdir -p '$remoteDir'"
            }
            scp $file.local "${server}:$($file.remote)"
            if ($LASTEXITCODE -ne 0) {
                throw "Kopyalama basarisiz: $($file.local)"
            }
        }
    }

    Invoke-Step "Eski admin asset dosyalari siliniyor..." {
        Invoke-Remote "cd $remotePath && rm -f public/admin/assets/index-CCE9QXg-.js public/admin/assets/index-D2d4a24B.css public/admin/assets/index-iFScmR68.js public/admin/assets/index-CdCGamty.css public/admin/assets/index-Cq0cRwjf.js public/admin/assets/index-D-6cwwv-.css public/admin/assets/index-D2OgMFJi.js public/admin/assets/index-BbJltiJA.css public/admin/assets/index-CFZV5nIe.js public/admin/assets/index-DCz9YXY1.css public/admin/assets/index-BeegeQ0q.js public/admin/assets/index-DoRAorkR.js public/admin/assets/index-iE6iw9Dy.js public/admin/assets/index-1nfdH1oI.css public/admin/assets/index-BaUCPxL7.js public/admin/assets/index-DHJPX7ab.css public/admin/assets/index-CFcHLZxP.js public/admin/assets/index-BNvx2f9U.js"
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
        Test-Url -Url "$baseUrl/admin/scraper" -ContainsText "Admin Paneli"
        Test-Url -Url "$baseUrl/login.html" -ContainsText "loginForm"
        Test-Url -Url "$baseUrl/register.html" -ContainsText "registerForm"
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
