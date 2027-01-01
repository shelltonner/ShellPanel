param([Parameter(Mandatory=$true)][string]$Path)
Add-Type -AssemblyName System.Drawing
$bmp=[Drawing.Bitmap]::new(128,128)
$g=[Drawing.Graphics]::FromImage($bmp)
$pulse=[Drawing.Pen]::new([Drawing.ColorTranslator]::FromHtml('#FFC935'),4)
try {
  $g.Clear([Drawing.Color]::Transparent)
  $g.SmoothingMode=[Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.ScaleTransform(2,2)
  $g.FillEllipse([Drawing.Brushes]::Black,0,0,64,64)
  $pulse.StartCap=$pulse.EndCap=[Drawing.Drawing2D.LineCap]::Round
  $pulse.LineJoin=[Drawing.Drawing2D.LineJoin]::Round
  $points=foreach($xy in '13,34','22,34','27,20','35,45','41,28','45,34','51,34'){
    $pair=$xy.Split(',')
    [Drawing.Point]::new([int]$pair[0],[int]$pair[1])
  }
  $g.DrawLines($pulse,[Drawing.Point[]]$points)
  $png=[IO.MemoryStream]::new()
  $bmp.Save($png,[Drawing.Imaging.ImageFormat]::Png)
  $file=[IO.BinaryWriter]::new([IO.File]::Create($Path))
  try {
    $file.Write([byte[]](0,0,1,0,1,0,128,128,0,0,1,0,32,0))
    $file.Write([int]$png.Length)
    $file.Write([int]22)
    $file.Write([byte[]]$png.ToArray())
  } finally {$file.Dispose();$png.Dispose()}
} finally {$pulse.Dispose();$g.Dispose();$bmp.Dispose()}
