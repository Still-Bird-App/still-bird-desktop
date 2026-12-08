[CmdletBinding(DefaultParameterSetName = 'Signed')]
param(
    [Parameter(Mandatory)]
    [string[]] $LiteralPath,

    [Parameter(Mandatory, ParameterSetName = 'Signed')]
    [ValidateNotNullOrEmpty()]
    [string] $ExpectedPublisher,

    [Parameter(Mandatory, ParameterSetName = 'Unsigned')]
    [switch] $RequireUnsigned
)

$ErrorActionPreference = 'Stop'

foreach ($path in $LiteralPath) {
    $file = Get-Item -LiteralPath $path
    if ($file -isnot [System.IO.FileInfo]) {
        throw "Expected a file: $path"
    }

    $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
    if ($RequireUnsigned) {
        if ($signature.Status -ne 'NotSigned') {
            throw "Expected an unsigned file: $path ($($signature.Status))"
        }
        continue
    }

    if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode') {
        throw "Expected a valid embedded Authenticode signature: $path ($($signature.Status), $($signature.SignatureType))"
    }
    if ($signature.SignerCertificate.Subject -cne $ExpectedPublisher) {
        throw "Unexpected signing certificate subject for ${path}: $($signature.SignerCertificate.Subject)"
    }
    if (-not $signature.TimeStamperCertificate) {
        throw "Missing Authenticode timestamp: $path"
    }
}
