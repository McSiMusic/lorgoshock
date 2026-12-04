# Saves the image from the Windows clipboard to art-candidates/<Batch>/raw/<Name>.png and clears the clipboard.
# Used in the Gemini web UI workflow (see .claude/skills/lorgoshock-art/SKILL.md):
#   powershell -ExecutionPolicy Bypass -File scripts/save-clipboard-image.ps1 -Batch stage-2 -Name lorgo-junior-man-1
param(
  [Parameter(Mandatory = $true)][string]$Batch,
  [Parameter(Mandatory = $true)][string]$Name
)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$img = [System.Windows.Forms.Clipboard]::GetImage()
if (-not $img) { Write-Output "no image in clipboard"; exit 1 }
$dir = Join-Path (Split-Path -Parent $PSScriptRoot) "art-candidates\$Batch\raw"
New-Item -ItemType Directory -Force $dir | Out-Null
$path = Join-Path $dir "$Name.png"
$img.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
Write-Output "saved $path $($img.Width)x$($img.Height)"
# Clear so the next copy cannot be confused with this one.
[System.Windows.Forms.Clipboard]::Clear()
