# DEMOQED 2026 Talk Poster Provenance

Speaker-only 16:9 stills extracted from the eight original `3840x2160` 30 fps DEMOQED 2026 recordings.

The selected frames show the speaker inset, whose clean pixel bounds are `x=2824..3783`, `y=238..1031`. Those bounds exclude the slide panel, top accent border, and lower third. Each frame was extracted with accurate seeking (`ffmpeg -ss <t-2> -i <file> -ss 2 -frames:v 1`), cropped to 16:9, scaled with Lanczos to `960x540` when needed, and encoded as a progressive JPEG (`quality: 88`, `mozjpeg: true`) under `public/demoqed-2026/posters/<slug>.jpg`.

| Order | Slug | Source file | Timestamp (s) | Crop (`x,y,w,h`) | Notes |
| --- | --- | --- | ---: | --- | --- |
| 01 | `aman-sharma-konstantin-tsoy` | `Demoqed_2026_01_Konstantin_Aman_v03.mp4` | `742.3` | `2824,252,960,540` | Konstantin Tsoy smiling forward; Aman Sharma's portion (`>=784s`) is slides-only with no camera feed. |
| 02 | `mike-english` | `Demoqed_2026_02_MikeEnglish.mp4` | `656.7` | `2872,260,912,513` | Direct smile facing audience; left edge trimmed past bright stage wall. |
| 03 | `david-von-wrangel` | `Demoqed_2026_03_DavidvonWrangel.mp4` | `351.9` | `2824,252,960,540` | Forward gaze with open left-hand gesture against dark/crimson curtain. |
| 04 | `sam-bhattacharyya` | `Demoqed_2026_04_SamBhattacharyya.mp4` | `454.7` | `2824,252,960,540` | Raised right-hand gesture with direct audience gaze and rich theater contrast. |
| 05 | `vanessa-pyne` | `Demoqed_2026_05_VanessaPyne.mp4` | `471.1` | `2872,260,912,513` | Warm candid smile facing forward in T-120 sweatshirt. |
| 06 | `will-law` | `Demoqed_2026_06_WillLaw.mp4` | `341.3` | `2888,262,896,504` | Two-hand explaining gesture; left edge trimmed past bright wall strip. |
| 07 | `alan-frindell` | `Demoqed_2026_07_AlanFrindell.mp4` | `314.8` | `2824,252,960,540` | Two-hand gesture with open audience gaze against crimson curtain. |
| 08 | `luke-curley` | `Demoqed_2026_08_LukeCurley.mp4` | `257.2` | `3060,284,720,405` | Warm smile cropped clear of left projection wall. |
