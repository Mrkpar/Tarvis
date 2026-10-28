param(
  [Parameter(Mandatory = $true)]
  [string]$ProjectDir
)

$ErrorActionPreference = "Stop"

function Resolve-Executable([string]$Name) {
  $command = Get-Command $Name -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  throw "$Name was not found on Shadow. Add it to PATH before rendering."
}

$ffmpeg = Resolve-Executable "ffmpeg"
$ffprobe = Resolve-Executable "ffprobe"
$project = [System.IO.Path]::GetFullPath($ProjectDir)
$source = Join-Path $project "source"
if (-not (Test-Path -LiteralPath $source -PathType Container)) {
  throw "Source directory not found: $source"
}

$archives = @(Get-ChildItem -LiteralPath $source -Filter "generation-*.zip" -File | Sort-Object Name)
if ($archives.Count -lt 2) {
  throw "Expected at least two Brev ZIP archives; found $($archives.Count)."
}

$generationFolders = @()
foreach ($archive in $archives) {
  $folderName = [System.IO.Path]::GetFileNameWithoutExtension($archive.Name)
  $folder = Join-Path $project $folderName
  if (Test-Path -LiteralPath $folder) { Remove-Item -LiteralPath $folder -Recurse -Force }
  New-Item -ItemType Directory -Path $folder -Force | Out-Null
  Expand-Archive -LiteralPath $archive.FullName -DestinationPath $folder -Force
  $tracks = @(Get-ChildItem -LiteralPath $folder -Recurse -File | Where-Object { $_.Extension -match '^\.(mp3|wav|m4a|aac)$' } | Sort-Object FullName)
  if ($tracks.Count -lt 2) {
    throw "Archive $($archive.Name) contains fewer than two audio tracks."
  }
  $generationFolders += ,@($tracks[0], $tracks[1])
}

# Interleave generated pairs so tracks from the same prompt are not adjacent.
$orderedTracks = @()
for ($trackIndex = 0; $trackIndex -lt 2; $trackIndex++) {
  foreach ($generation in $generationFolders) {
    $orderedTracks += $generation[$trackIndex]
  }
}
if ($orderedTracks.Count -lt 4) { throw "At least four tracks are required for the test render." }

$concatFile = Join-Path $project "audio-concat.txt"
$concatLines = foreach ($track in $orderedTracks) {
  $escaped = $track.FullName.Replace('\', '/').Replace("'", "'\''")
  "file '$escaped'"
}
[System.IO.File]::WriteAllLines($concatFile, $concatLines, [System.Text.UTF8Encoding]::new($false))

$audioOut = Join-Path $project "combined-audio.mp3"
$videoOut = Join-Path $project "moodtide-video.mp4"
$svg = Join-Path $project "background.svg"
$png = Join-Path $project "background.png"
$rainSvg = Join-Path $project "rain.svg"
$rainPng = Join-Path $project "rain.png"
if (-not (Test-Path -LiteralPath $svg -PathType Leaf)) { throw "Mood artwork SVG not found: $svg" }
if (-not (Test-Path -LiteralPath $rainSvg -PathType Leaf)) { throw "Rain overlay SVG not found: $rainSvg" }

& $ffmpeg -hide_banner -y -f concat -safe 0 -i $concatFile -vn -c:a libmp3lame -q:a 2 $audioOut
if ($LASTEXITCODE -ne 0) { throw "FFmpeg audio concatenation failed with exit code $LASTEXITCODE." }

$programFilesX86 = [Environment]::GetEnvironmentVariable("ProgramFiles(x86)")
$edgeCandidates = @()
if ($programFilesX86) {
  $candidate = Join-Path $programFilesX86 "Microsoft\Edge\Application\msedge.exe"
  if (Test-Path -LiteralPath $candidate -PathType Leaf) { $edgeCandidates += $candidate }
}
if ($env:ProgramFiles) {
  $candidate = Join-Path $env:ProgramFiles "Microsoft\Edge\Application\msedge.exe"
  if (Test-Path -LiteralPath $candidate -PathType Leaf) { $edgeCandidates += $candidate }
}
if (-not $edgeCandidates) { throw "Microsoft Edge is required on Shadow to render the generated SVG artwork to PNG." }
$edge = $edgeCandidates[0]
$svgUri = "file:///" + $svg.Replace('\', '/').Replace(' ', '%20')
if (Test-Path -LiteralPath $png) { Remove-Item -LiteralPath $png -Force }
& $edge --headless=new --disable-gpu --hide-scrollbars --default-background-color=00000000 --window-size=1920,1080 "--screenshot=$png" $svgUri 2>$null
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $png -PathType Leaf)) {
  throw "Edge could not rasterize the generated artwork SVG."
}
$rainUri = "file:///" + $rainSvg.Replace("\", "/").Replace(" ", "%20")
if (Test-Path -LiteralPath $rainPng) { Remove-Item -LiteralPath $rainPng -Force }
& $edge --headless=new --disable-gpu --hide-scrollbars --default-background-color=00000000 --window-size=1920,1080 "--screenshot=$rainPng" $rainUri 2>$null
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $rainPng -PathType Leaf)) {
  throw "Edge could not rasterize the rain overlay SVG."
}

$duration = (& $ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 $audioOut | Select-Object -First 1)
$durationSeconds = [double]::Parse($duration, [System.Globalization.CultureInfo]::InvariantCulture)
if ($durationSeconds -le 0) { throw "Could not determine combined audio duration." }

$filter = "[0:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,zoompan=z='min(zoom+0.00008,1.06)':d=1:s=1920x1080:fps=30[bg];[1:v]format=rgba,split[rain1][rain2];[bg][rain1]overlay=x=0:y='mod(t*500,H)-H':eval=frame[tmp];[tmp][rain2]overlay=x=0:y='mod(t*500,H)':eval=frame[wet];[wet]eq=brightness='if(lt(mod(t,19),0.10),0.18,0)':eval=frame[v]"
& $ffmpeg -hide_banner -y -loop 1 -framerate 30 -i $png -loop 1 -framerate 30 -i $rainPng -i $audioOut -filter_complex $filter -map "[v]" -map "2:a:0" -t $durationSeconds -r 30 -c:v libx264 -preset veryfast -crf 25 -pix_fmt yuv420p -c:a aac -b:a 192k -shortest -movflags +faststart $videoOut
if ($LASTEXITCODE -ne 0) { throw "FFmpeg MP4 render failed with exit code $LASTEXITCODE." }

$videoProbe = & $ffprobe -v error -show_entries format=duration,size -of json $videoOut | ConvertFrom-Json
if (-not (Test-Path -LiteralPath $videoOut -PathType Leaf) -or [double]$videoProbe.format.duration -le 0) {
  throw "Output MP4 validation failed."
}

[PSCustomObject]@{
  success = $true
  projectDirectory = $project
  audioFile = $audioOut
  audioDurationSeconds = [math]::Round($durationSeconds, 2)
  videoFile = $videoOut
  videoDurationSeconds = [math]::Round([double]$videoProbe.format.duration, 2)
  videoBytes = [long]$videoProbe.format.size
  trackOrder = @($orderedTracks | ForEach-Object { $_.Name })
} | ConvertTo-Json -Depth 5
