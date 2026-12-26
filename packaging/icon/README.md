# ChudHUD icon

Original art for ChudHUD (MIT, same as the repo code). No third-party assets,
fonts or logos are used.

| File | Use |
| --- | --- |
| `chudhud.ico` | Windows app/installer/shortcut icon (16, 24, 32, 48, 64, 128, 256) |
| `chudhud-256.png` | 256×256 PNG (docs, winget/store style listings) |
| `chudhud-512.png` | 512×512 PNG master |
| `chudhud.svg` | Vector source of the same design |
| `preview-sizes.png` | Contact sheet: every size on dark and light backgrounds |
| `generate_icon.py` | Rebuilds the PNG/ICO files with Pillow |

Design: near-black navy tile (`--panel`), CT blue / T yellow side bars like the
HUD's team strips, a white reticle (ring + four cardinal ticks) and a geometric
"C" monogram. 16–32 px frames are drawn from a thicker-stroke variant so they
stay legible in the taskbar and Start menu.

Regenerate after changing the design:

```powershell
python packaging\icon\generate_icon.py
```

`chudhud.ico` is intended to be embedded by electron-builder via `win.icon`.
