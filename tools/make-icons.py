"""生成 Folder Diff 应用图标（Tauri 需要的全套尺寸）。

设计：圆角蓝底 + 白色文档/文件夹剪影 + 右下角绿色加号，
对应「文件夹差异比对与同步」的产品语义。最后一级 512px 母版，
再缩放导出 Tauri 所需的 png / ico / icns。
"""
import os
import subprocess
import shutil
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICONSET = os.path.join(ROOT, 'src-tauri', 'icons')
TMP_ICONSET = os.path.join('/tmp', 'fd_app.iconset')

BLUE = (37, 99, 235, 255)      # #2563eb（--primary-hover）
BLUE_LITE = (59, 130, 246, 255)  # #3b82f6（--primary）
GREEN = (16, 185, 129, 255)    # #10b981（--success）
WHITE = (255, 255, 255, 255)

SIZE = 1024  # 母版，导出时再缩放，保证小尺寸锐利


def lerp(a, b, t):
    return tuple(int(x + (y - x) * t) for x, y in zip(a, b))


def draw_base(size):
    """返回已画好背景渐变（上浅下深的蓝）的画布。"""
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    for y in range(size):
        t = y / max(1, size - 1)
        d.line([(0, y), (size, y)], fill=lerp(BLUE_LITE, BLUE, t))
    return img, d


def draw_round_mask(size, radius_ratio=0.22):
    mask = Image.new('L', (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, size - 1, size - 1], radius=int(size * radius_ratio), fill=255
    )
    return mask


def draw_folder(d, cx, cy, w, h, color, tab_ratio=0.36, tab_h_ratio=0.16):
    """画一个文件夹剪影，(cx, cy) 为中心。"""
    tw = w * tab_ratio
    th = h * tab_h_ratio
    x0, y0 = cx - w / 2, cy - h / 2
    x1, y1 = cx + w / 2, cy + h / 2
    # 左上方突出标签
    d.rounded_rectangle(
        [x0, y0 - th * 0.55, x0 + tw, y0 + th * 0.75],
        radius=int(th * 0.35), fill=color
    )
    # 主体
    d.rounded_rectangle([x0, y0 + th * 0.35, x1, y1], radius=int(th * 0.5), fill=color)


def build(size=SIZE):
    img, d = draw_base(size)
    u = size / 1024.0  # 单位缩放

    # 主文件夹（略偏左上）
    draw_folder(d, size * 0.455, size * 0.50, size * 0.66, size * 0.50, WHITE)

    # 次文件夹（偏右下，稍微半透明表示"目标"）
    overlay = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    od = ImageDraw.Draw(overlay)
    draw_folder(od, size * 0.585, size * 0.60, size * 0.42, size * 0.32, BLUE_LITE)
    img = Image.alpha_composite(img, overlay)
    d = ImageDraw.Draw(img)

    # 右下角绿色圆形徽章 + 白色加号（表示"新增/同步"）
    badge_r = int(size * 0.115)
    bx, by = int(size * 0.755), int(size * 0.755)
    d.ellipse([bx - badge_r, by - badge_r, bx + badge_r, by + badge_r],
              fill=(255, 255, 255, 255))
    d.ellipse([bx - badge_r + int(8 * u), by - badge_r + int(8 * u),
               bx + badge_r - int(8 * u), by + badge_r - int(8 * u)],
              fill=GREEN)

    bar_w = int(badge_r * 0.86)
    bar_t = max(2, int(size * 0.026))
    d.rounded_rectangle([bx - bar_w, by - bar_t // 2, bx + bar_w, by + bar_t // 2],
                        radius=bar_t // 2, fill=WHITE)
    d.rounded_rectangle([bx - bar_t // 2, by - bar_w, bx + bar_t // 2, by + bar_w],
                        radius=bar_t // 2, fill=WHITE)

    img.putalpha(draw_round_mask(size))
    return img


def main():
    os.makedirs(ICONSET, exist_ok=True)
    base = build(SIZE)

    # 1) 各尺寸 PNG（Tauri 常用清单）
    targets = {
        '32x32.png': 32,
        '128x128.png': 128,
        '128x128@2x.png': 256,
        'icon.png': 512,
    }
    for name, size in targets.items():
        base.resize((size, size), Image.LANCZOS).save(
            os.path.join(ICONSET, name), 'PNG')

    # 2) Windows .ico（多尺寸打包）
    base.save(
        os.path.join(ICONSET, 'icon.ico'),
        'ICO',
        sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)]
    )

    # 3) macOS .icns（走 iconutil，Pillow 的 ICNS 支持不完整）
    #    iconutil 要求：目录名以 .iconset 结尾，
    #    文件名必须是 icon_<px>x<px>.png 或 icon_<px>x<px>@2x.png，
    #    且 @2x 文件的实际像素必须是标注尺寸的两倍。
    if os.path.exists(TMP_ICONSET):
        shutil.rmtree(TMP_ICONSET)
    os.makedirs(TMP_ICONSET)
    for label, px in (('16x16', 16), ('16x16@2x', 32),
                      ('32x32', 32), ('32x32@2x', 64),
                      ('128x128', 128), ('128x128@2x', 256),
                      ('256x256', 256), ('256x256@2x', 512),
                      ('512x512', 512), ('512x512@2x', 1024)):
        base.resize((px, px), Image.LANCZOS).save(
            os.path.join(TMP_ICONSET, 'icon_%s.png' % label), 'PNG')
    subprocess.run(['iconutil', '-c', 'icns', TMP_ICONSET,
                    '-o', os.path.join(ICONSET, 'icon.icns')], check=True)
    shutil.rmtree(TMP_ICONSET, ignore_errors=True)

    for f in sorted(os.listdir(ICONSET)):
        p = os.path.join(ICONSET, f)
        print('%-22s %8d bytes' % (f, os.path.getsize(p)))


if __name__ == '__main__':
    main()
