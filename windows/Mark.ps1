param([Parameter(Mandatory=$true)][string]$Path)
Add-Type -AssemblyName System.Drawing
$bmp=[Drawing.Bitmap]::new(128,128)
$g=[Drawing.Graphics]::FromImage($bmp)
$blue=[Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(83,155,255))
try {
  $g.Clear([Drawing.Color]::FromArgb(17,23,34))
  $g.SmoothingMode=[Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.ScaleTransform(128/44,128/44)
  $points=foreach($xy in '9,10','35,10','31,15','14,15','14,19','35,19','35,34','9,34','13,29','30,29','30,24','9,24'){
    $pair=$xy.Split(',')
    [Drawing.Point]::new([int]$pair[0],[int]$pair[1])
  }
  $g.FillPolygon($blue,[Drawing.Point[]]$points)
  $png=[IO.MemoryStream]::new()
  $bmp.Save($png,[Drawing.Imaging.ImageFormat]::Png)
  $file=[IO.BinaryWriter]::new([IO.File]::Create($Path))
  try {
    $file.Write([byte[]](0,0,1,0,1,0,128,128,0,0,1,0,32,0))
    $file.Write([int]$png.Length)
    $file.Write([int]22)
    $file.Write([byte[]]$png.ToArray())
  } finally {$file.Dispose();$png.Dispose()}
} finally {$blue.Dispose();$g.Dispose();$bmp.Dispose()}
