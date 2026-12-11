# -*- coding: utf-8 -*-
"""
生成桌面应用图标
------------------------------------------------------------------
以「新能源学院 logo」为主体，底部叠加渐变「电气」文字。
输出 build/icon.png（512x512）与 build/icon.ico（多尺寸）。
重新生成：python scripts/gen-app-icon.py
"""
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.environ.get(
    "SCJ_LOGO_SRC",
    r"C:\Users\elder\WPSDrive\1613605047\WPS云盘\教学处理文档\2024~2025学年文档\新能源学院logo.jpg",
)
OUT_DIR = os.path.join(ROOT, "build")
FONT_PATH = os.environ.get("SCJ_ICON_FONT", r"C:\Windows\Fonts\msyhbd.ttc")
TEXT = os.environ.get("SCJ_ICON_TEXT", "电气")

SIZE = 512
BLUE = (11, 95, 165, 255)
GREEN = (74, 184, 71, 255)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(4))


def make_gradient(w, h, horizontal=True):
    """生成蓝→绿渐变图"""
    grad = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(grad)
    n = w if horizontal else h
    for i in range(n):
        color = lerp(BLUE, GREEN, i / max(n - 1, 1))
        if horizontal:
            d.line([(i, 0), (i, h)], fill=color)
        else:
            d.line([(0, i), (w, i)], fill=color)
    return grad


def main():
    if not os.path.isfile(SRC):
        raise SystemExit(f"找不到 logo 源文件：{SRC}")
    os.makedirs(OUT_DIR, exist_ok=True)

    canvas = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))

    # 1) 白色圆角方形底，带一圈淡蓝绿渐变描边
    bg = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    bd = ImageDraw.Draw(bg)
    bd.rounded_rectangle([6, 6, SIZE - 7, SIZE - 7], radius=88, fill=(255, 255, 255, 255))
    border = make_gradient(SIZE, SIZE)
    border_mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(border_mask).rounded_rectangle([6, 6, SIZE - 7, SIZE - 7], radius=88, outline=255, width=5)
    bg.paste(border, (0, 0), border_mask)
    canvas.alpha_composite(bg)

    # 2) 学院圆形徽标：近白像素透明化，只保留彩色圆环与图形
    logo = Image.open(SRC).convert("RGBA")
    logo_w = 384
    logo_h = round(logo.height * logo_w / logo.width)
    logo = logo.resize((logo_w, logo_h), Image.LANCZOS)
    px = logo.load()
    for y in range(logo_h):
        for x in range(logo_w):
            r, g, b, a = px[x, y]
            if r >= 238 and g >= 238 and b >= 238:
                px[x, y] = (r, g, b, 0)
    lx = (SIZE - logo_w) // 2
    canvas.alpha_composite(logo, (lx, 12))

    # 3) 底部渐变「电气」文字
    font = ImageFont.truetype(FONT_PATH, 92)
    probe = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    box = probe.textbbox((0, 0), TEXT, font=font)
    tw, th = box[2] - box[0], box[3] - box[1]
    mask = Image.new("L", (tw, th + 8), 0)
    ImageDraw.Draw(mask).text((-box[0], -box[1] + 2), TEXT, font=font, fill=255)
    grad = make_gradient(tw, th + 8)
    text_img = Image.new("RGBA", (tw, th + 8), (0, 0, 0, 0))
    text_img.paste(grad, (0, 0), mask)
    tx = (SIZE - tw) // 2
    ty = 400 + (100 - (th + 8)) // 2
    canvas.alpha_composite(text_img, (tx, ty))

    # 4) 文字下方渐变细线，呼应圆环配色
    line = make_gradient(220, 5)
    canvas.alpha_composite(line, ((SIZE - 220) // 2, 494))

    png_path = os.path.join(OUT_DIR, "icon.png")
    ico_path = os.path.join(OUT_DIR, "icon.ico")
    canvas.save(png_path)
    canvas.save(
        ico_path,
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    print(f"logo 源图: {logo.size[0]}x{logo.size[1]} -> {logo_w}x{logo_h}")
    print(f"已生成: {png_path}")
    print(f"已生成: {ico_path} ({os.path.getsize(ico_path)} bytes)")


if __name__ == "__main__":
    main()
