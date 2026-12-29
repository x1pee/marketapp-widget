# Windows PowerShell 5.1 or PowerShell 7, Windows x64
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$cache = Join-Path $PSScriptRoot '.packages'
$output = Join-Path $PSScriptRoot 'build\MarketApp Widget'
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
if (!(Test-Path -LiteralPath "$framework\WPF\UIAutomationClient.dll")) {
    throw 'Install .NET Framework 4.8 on Windows x64.'
}
if (Get-Process -Name 'MarketApp Widget' -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -eq "$output\MarketApp Widget.exe" }) {
    throw 'Close this build of MarketApp Widget before rebuilding.'
}

$null = New-Item -ItemType Directory -Force -Path $cache
$stage = (New-Item -ItemType Directory -Path (Join-Path $cache ([guid]::NewGuid().ToString('N')))).FullName
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Get-WidgetSha256([string]$Path) {
    $stream = [IO.File]::OpenRead($Path)
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try {
        return [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '')
    } finally {
        $algorithm.Dispose()
        $stream.Dispose()
    }
}

function Get-WidgetPackage {
    param([string]$Name, [string]$Url, [string]$Sha256)
    $archive = Join-Path $cache $Name
    if (!(Test-Path -LiteralPath $archive -PathType Leaf)) {
        $download = Join-Path $stage $Name
        Write-Host "Downloading $Name"
        & curl.exe -fsSL --proto '=https' --proto-redir '=https' --retry 2 --max-time 180 -o $download $Url
        if ($LASTEXITCODE -ne 0) { throw "Download failed for $Name." }
        if ((Get-WidgetSha256 $download) -ne $Sha256) {
            throw "Unexpected SHA256 for $Name."
        }
        Move-Item -LiteralPath $download -Destination $archive
    } elseif ((Get-WidgetSha256 $archive) -ne $Sha256) {
        throw "Unexpected SHA256. Remove $archive and build again."
    }
    return $archive
}

try {
    $nuget = 'https://api.nuget.org/v3-flatcontainer'
    $compiler = Get-WidgetPackage 'roslyn-4.14.0.nupkg' "$nuget/microsoft.net.compilers.toolset/4.14.0/microsoft.net.compilers.toolset.4.14.0.nupkg" '941A9CF3EA618D88D01A3DD6B1A45A06BCF07716A9F81CE4031CAA3EDD24A845'
    $webview = Get-WidgetPackage 'webview2-1.0.4370.26.nupkg' "$nuget/microsoft.web.webview2/1.0.4370.26/microsoft.web.webview2.1.0.4370.26.nupkg" '1C0DACAC84B70109B3FD42F90C53A0BA942ABC3A87590D7A4E0CCD86E4A06CF4'
    $lottie = Get-WidgetPackage 'lottie-web-5.13.0.tgz' 'https://registry.npmjs.org/lottie-web/-/lottie-web-5.13.0.tgz' '00F306A9B5669ABF9622C418B549681D1B858E0B7FA7EA6ADC0772CA57C3FD4F'
    [IO.Compression.ZipFile]::ExtractToDirectory($compiler, "$stage\roslyn")
    [IO.Compression.ZipFile]::ExtractToDirectory($webview, "$stage\webview2")
    & tar.exe -xzf $lottie -C $stage package/build/player/lottie_light.min.js package/LICENSE.md
    if ($LASTEXITCODE -ne 0) { throw 'Unable to unpack Lottie.' }

    $web = "$stage\webview2\lib\net462"
    $references = @(
        "$framework\System.Windows.Forms.dll"
        "$framework\System.Drawing.dll"
        "$framework\System.Net.Http.dll"
        "$framework\System.Web.Extensions.dll"
        "$framework\WPF\UIAutomationClient.dll"
        "$framework\WPF\UIAutomationTypes.dll"
        "$framework\WPF\WindowsBase.dll"
        "$web\Microsoft.Web.WebView2.Core.dll"
        "$web\Microsoft.Web.WebView2.WinForms.dll"
    ) | ForEach-Object { "/reference:$_" }
    $null = New-Item -ItemType Directory -Force -Path "$output\ui","$output\source"
    & "$stage\roslyn\tasks\net472\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ /utf8output /codepage:65001 /deterministic "/out:$output\MarketApp Widget.exe" @references "$PSScriptRoot\Widget.cs"
    if ($LASTEXITCODE -ne 0) { throw 'Compilation failed.' }

    foreach ($asset in 'index.html','widget.css','widget.js','crystal.svg','google-sans-cyrillic.woff2','google-sans-latin.woff2','Google Sans OFL.txt') {
        Copy-Item -LiteralPath "$PSScriptRoot\ui\$asset" -Destination "$output\ui"
    }
    Copy-Item -LiteralPath "$PSScriptRoot\source\feed.js" -Destination "$output\source"
    Copy-Item -LiteralPath "$stage\package\build\player\lottie_light.min.js" -Destination "$output\ui"
    Copy-Item -LiteralPath "$stage\package\LICENSE.md" -Destination "$output\ui\Lottie LICENSE.md"
    Copy-Item -LiteralPath "$web\Microsoft.Web.WebView2.Core.dll","$web\Microsoft.Web.WebView2.WinForms.dll","$stage\webview2\runtimes\win-x64\native\WebView2Loader.dll" -Destination $output
    Copy-Item -LiteralPath "$stage\webview2\LICENSE.txt" -Destination "$output\WebView2 LICENSE.txt"
    Write-Host "Built $output\MarketApp Widget.exe"
} finally {
    # Only the fresh extraction directory belongs to this run.
    if ([IO.Path]::GetDirectoryName($stage) -eq $cache -and [IO.Path]::GetFileName($stage) -match '^[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
}
