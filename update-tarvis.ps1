$ErrorActionPreference = "Stop"

$TarvisPath = "C:\Users\HP\Tarvis"
$LogPath = Join-Path $TarvisPath "tarvis-updater.log"

function Write-Log($Message) {
    $timestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    "$timestamp - $Message" | Add-Content -Path $LogPath
}

Set-Location $TarvisPath

Write-Log "Updater started."

# Make sure the working tree is clean.
$status = git status --porcelain

if ($status) {
    Write-Log "Local changes detected. Update skipped."
    exit 0
}

# Update our knowledge of origin/main without changing files.
git fetch origin main

$localCommit = (git rev-parse HEAD).Trim()
$remoteCommit = (git rev-parse origin/main).Trim()

Write-Log "Local commit:  $localCommit"
Write-Log "Remote commit: $remoteCommit"

if ($localCommit -eq $remoteCommit) {
    Write-Log "Tarvis is already up to date."
    exit 0
}

Write-Log "New version detected."

git pull --ff-only origin main

if ($LASTEXITCODE -ne 0) {
    Write-Log "git pull failed. Tarvis was NOT restarted."
    exit 1
}

Write-Log "Git update successful."

Write-Log "Stopping Tarvis Scheduled Task."
Stop-ScheduledTask -TaskName "Tarvis"

Start-Sleep -Seconds 2

Write-Log "Starting Tarvis Scheduled Task."
Start-ScheduledTask -TaskName "Tarvis"

Start-Sleep -Seconds 3

$task = Get-ScheduledTask -TaskName "Tarvis"

if ($task.State -eq "Running") {
    Write-Log "Tarvis restarted successfully."
} else {
    Write-Log "WARNING: Tarvis task is not running. State: $($task.State)"
}

Write-Log "Updater finished."
