"""Optional regeneration of the native UI font. Run with fonttools and brotli."""
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont

base = Path(__file__).resolve().parent
font = TTFont(base.parent / "web/han.woff2", recalcTimestamp=False)
font.flavor = None
chars = set("".join(p.read_text(encoding="utf-8") for p in base.glob("*.java")))
chars.update(chr(c) for c in range(32,127))
opts = subset.Options()
opts.name_IDs = [0, 5, 8, 9, 11, 13, 14]
worker = subset.Subsetter(options=opts)
worker.populate(text="".join(sorted(chars)))
worker.subset(font)
for key, value in {1:"Panel UI", 2:"Regular", 3:"Panel UI Regular 1.0",
                   4:"Panel UI Regular", 6:"PanelUI-Regular"}.items():
    font["name"].setName(value, key, 3, 1, 0x409)
missing = [ch for ch in chars if 0x4e00 <= ord(ch) <= 0x9fff and ord(ch) not in font.getBestCmap()]
if missing:
    raise ValueError("Missing characters: " + "".join(sorted(missing)))
font.save(base / "panel-ui.ttf")
