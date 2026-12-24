# -*- coding: utf-8 -*-
"""手绘便签风格教程：参考白萝卜生长周期手绘图，重做 AI阅卷助手教程。"""
from PIL import Image, ImageDraw, ImageFont
import math

W, H = 2000, 3900
OUT = r"F:\AI自动阅卷2\AI阅卷助手-使用教程.png"

FONT_REG = r"C:\Windows\Fonts\msyh.ttc"
FONT_BOLD = r"C:\Windows\Fonts\msyhbd.ttc"

CREAM = (255, 253, 244, 255)
INK = (63, 76, 58, 255)
GREEN = (58, 132, 74, 255)
DEEP_GREEN = (38, 92, 52, 255)
RED = (201, 78, 72, 255)
PINK = (238, 143, 143, 255)
ORANGE = (224, 143, 65, 255)
PURPLE = (143, 104, 178, 255)
BLUE = (72, 132, 186, 255)
LIGHT_GREEN = (226, 242, 214, 255)
LIGHT_RED = (253, 232, 226, 255)
LIGHT_BLUE = (228, 240, 250, 255)
LIGHT_YELLOW = (255, 247, 214, 255)


def font(size, bold=False):
    return ImageFont.truetype(FONT_BOLD if bold else FONT_REG, size)


img = Image.new("RGB", (W, H), CREAM[:3])
d = ImageDraw.Draw(img, "RGBA")

# 纸张底色与淡点纹理
for y in range(0, H, 34):
    for x in range(0, W, 34):
        d.ellipse((x, y, x + 2, y + 2), fill=(214, 220, 198, 90))
# 外圈红色虚线边框
dashed_outer = (26, 26, W - 26, H - 26)


def rounded_path(box, r, step=7):
    x1, y1, x2, y2 = box
    pts = []
    for x in range(x1 + r, x2 - r + 1, step):
        pts.append((x, y1))
    for a in range(270, 361, 6):
        rad = math.radians(a)
        pts.append((x2 - r + r * math.cos(rad), y1 + r + r * math.sin(rad)))
    for y in range(y1 + r, y2 - r + 1, step):
        pts.append((x2, y))
    for a in range(0, 91, 6):
        rad = math.radians(a)
        pts.append((x2 - r + r * math.cos(rad), y2 - r + r * math.sin(rad)))
    for x in range(x2 - r, x1 + r - 1, -step):
        pts.append((x, y2))
    for a in range(90, 181, 6):
        rad = math.radians(a)
        pts.append((x1 + r + r * math.cos(rad), y2 - r + r * math.sin(rad)))
    for y in range(y2 - r, y1 + r - 1, -step):
        pts.append((x1, y))
    for a in range(180, 271, 6):
        rad = math.radians(a)
        pts.append((x1 + r + r * math.cos(rad), y1 + r + r * math.sin(rad)))
    pts.append(pts[0])
    return pts


def dashed_rr(box, r, color, width=3, dash=16, gap=10):
    pts = rounded_path(box, r)
    on = True
    count = 0
    prev = pts[0]
    for p in pts[1:]:
        count += 1
        if on:
            d.line((prev[0], prev[1], p[0], p[1]), fill=color, width=width)
        if count >= (dash if on else gap):
            on = not on
            count = 0
        prev = p


def stroke_text(xy, s, f, fill, stroke=(255, 253, 244, 255), sw=3):
    x, y = xy
    for dx in range(-sw, sw + 1):
        for dy in range(-sw, sw + 1):
            if dx * dx + dy * dy <= sw * sw:
                d.text((x + dx, y + dy), s, font=f, fill=stroke)
    d.text((x, y), s, font=f, fill=fill)


def text(xy, s, f, fill, anchor=None):
    d.text(xy, s, font=f, fill=fill, anchor=anchor)


def wrap(s, f, max_w):
    lines, cur = [], ""
    for ch in s:
        if ch == "\n":
            lines.append(cur)
            cur = ""
            continue
        trial = cur + ch
        if d.textbbox((0, 0), trial, font=f)[2] <= max_w:
            cur = trial
        else:
            lines.append(cur)
            cur = ch
    if cur:
        lines.append(cur)
    return lines


def paragraph(x, y, s, f, fill, max_w, line_h, bullet=None):
    if bullet:
        d.ellipse((x, y + 11, x + 9, y + 20), fill=bullet, outline=DEEP_GREEN, width=1)
        tx = x + 24
    else:
        tx = x
    for line in wrap(s, f, max_w - (24 if bullet else 0)):
        text((tx, y), line, f, fill)
        y += line_h
    return y


def hand_icon(cx, cy, kind, color):
    white = CREAM
    d.ellipse((cx - 18, cy - 18, cx + 18, cy + 18), fill=color, outline=DEEP_GREEN, width=2)
    if kind == "gear":
        d.ellipse((cx - 7, cy - 7, cx + 7, cy + 7), outline=white, width=2)
        for a in range(0, 360, 45):
            rad = math.radians(a)
            d.line((cx + 9 * math.cos(rad), cy + 9 * math.sin(rad),
                    cx + 14 * math.cos(rad), cy + 14 * math.sin(rad)), fill=white, width=2)
    elif kind == "target":
        d.ellipse((cx - 9, cy - 9, cx + 9, cy + 9), outline=white, width=2)
        d.ellipse((cx - 4, cy - 4, cx + 4, cy + 4), fill=white)
    elif kind == "play":
        d.polygon([(cx - 6, cy - 9), (cx - 6, cy + 9), (cx + 10, cy)], fill=white)
    elif kind == "chart":
        d.rectangle((cx - 10, cy - 7, cx - 5, cy + 10), fill=white)
        d.rectangle((cx - 2, cy - 2, cx + 3, cy + 10), fill=white)
        d.rectangle((cx + 6, cy - 10, cx + 11, cy + 10), fill=white)
    elif kind == "cloud":
        d.ellipse((cx - 12, cy - 5, cx + 2, cy + 8), fill=white)
        d.ellipse((cx - 3, cy - 10, cx + 12, cy + 7), fill=white)
        d.rectangle((cx - 11, cy + 1, cx + 11, cy + 9), fill=white)
    elif kind == "key":
        d.ellipse((cx - 10, cy - 8, cx + 1, cy + 3), outline=white, width=2)
        d.line((cx, cy, cx + 11, cy + 11), fill=white, width=2)
        d.line((cx + 6, cy + 6, cx + 11, cy + 1), fill=white, width=2)
    elif kind == "coin":
        d.ellipse((cx - 11, cy - 11, cx + 11, cy + 11), outline=white, width=2)
        text((cx, cy + 1), "¥", font(19, True), white, anchor="mm")
    elif kind == "link":
        d.line((cx - 11, cy + 7, cx + 10, cy - 8), fill=white, width=3)
        d.ellipse((cx - 14, cy + 2, cx - 6, cy + 10), outline=white, width=2)
        d.ellipse((cx + 6, cy - 12, cx + 14, cy - 4), outline=white, width=2)


def chip(x, y, label, accent):
    f = font(22, True)
    w = d.textbbox((0, 0), label, font=f)[2] + 30
    d.rounded_rectangle((x, y, x + w, y + 46), radius=14,
                        fill=(255, 252, 238, 255), outline=(*accent[:3], 180), width=2)
    text((x + 15, y + 9), label, f, DEEP_GREEN)
    return x + w + 12


def heart(cx, cy, size, color):
    d.ellipse((cx - size, cy - size * 0.4, cx, cy + size * 0.5), fill=color)
    d.ellipse((cx, cy - size * 0.4, cx + size, cy + size * 0.5), fill=color)
    d.polygon([(cx - size * 0.95, cy + size * 0.15), (cx + size * 0.95, cy + size * 0.15), (cx, cy + size)], fill=color)


def leaf(cx, cy, color):
    d.ellipse((cx - 22, cy - 12, cx + 22, cy + 12), fill=color)
    d.line((cx - 18, cy + 10, cx + 18, cy - 10), fill=DEEP_GREEN, width=2)


def draw_mascot():
    # 可爱小助手：便签本 + 铅笔 + 笑脸
    d.rounded_rectangle((1450, 122, 1670, 310), radius=26, fill=(255, 255, 255, 240), outline=DEEP_GREEN, width=4)
    d.rounded_rectangle((1470, 145, 1650, 290), radius=18, fill=LIGHT_YELLOW, outline=GREEN, width=2)
    for yy in (180, 215, 250):
        d.line((1495, yy, 1625, yy), fill=(180, 200, 160, 180), width=3)
    # 眼睛与笑脸
    d.ellipse((1520, 190, 1536, 206), fill=DEEP_GREEN)
    d.ellipse((1586, 190, 1602, 206), fill=DEEP_GREEN)
    d.arc((1535, 205, 1587, 245), start=20, end=160, fill=RED, width=4)
    d.ellipse((1505, 212, 1522, 224), fill=PINK)
    d.ellipse((1600, 212, 1617, 224), fill=PINK)
    # 铅笔
    d.polygon([(1660, 290), (1700, 250), (1765, 315), (1725, 355)], fill=(255, 220, 120, 255), outline=DEEP_GREEN)
    d.polygon([(1660, 290), (1680, 270), (1745, 335), (1725, 355)], fill=(255, 190, 110, 255), outline=DEEP_GREEN)
    d.polygon([(1660, 290), (1725, 355), (1705, 345), (1672, 312)], fill=(245, 230, 200, 255), outline=DEEP_GREEN)
    d.rectangle((1700, 234, 1716, 250), fill=PINK, outline=DEEP_GREEN, width=2)
    # 小星星
    for sx, sy in (1400, 170), (1780, 190), (1425, 300):
        d.line((sx - 12, sy, sx + 12, sy), fill=ORANGE, width=4)
        d.line((sx, sy - 12, sx, sy + 12), fill=ORANGE, width=4)
    heart(1780, 300, 18, PINK)


def card(x, y, w, h, num, title, icon_kind, accent, details, chips=None, note=None):
    d.rounded_rectangle((x + 6, y + 8, x + w + 6, y + h + 8), radius=24, fill=(216, 224, 200, 70))
    d.rounded_rectangle((x, y, x + w, y + h), radius=24, fill=(255, 255, 252, 250))
    dashed_rr((x + 5, y + 5, x + w - 5, y + h - 5), 22, (*accent[:3], 190), width=2, dash=13, gap=8)
    hand_icon(x + 62, y + 58, icon_kind, accent)
    text((x + 100, y + 30), f"STEP {num:02d}", font(19, True), accent)
    stroke_text((x + 100, y + 54), title, font(35, True), INK, stroke=CREAM, sw=2)

    yy = y + 128
    body_font = font(24)
    for line in details:
        yy = paragraph(x + 40, yy, line, body_font, INK, w - 82, 40, bullet=accent)
        yy += 8

    if chips:
        yy += 8
        cx = x + 40
        row_y = yy
        for c in chips:
            nx = chip(cx, row_y, c, accent)
            if nx > x + w - 150:
                row_y += 58
                cx = x + 40
                nx = chip(cx, row_y, c, accent)
            cx = nx

    if note:
        ny = y + h - 84
        d.rounded_rectangle((x + 34, ny, x + w - 34, ny + 58), radius=14,
                            fill=LIGHT_YELLOW, outline=(*accent[:3], 130), width=2)
        text((x + 50, ny + 14), note, font(21), (96, 106, 86, 255))


def arrow(x, y1, y2, color):
    d.line((x, y1, x, y2 - 13), fill=color, width=4)
    d.polygon([(x - 10, y2 - 15), (x + 10, y2 - 15), (x, y2)], fill=color)


# ---------- 外框 ----------
dashed_rr(dashed_outer, 34, (*RED[:3], 170), width=3, dash=18, gap=12)
leaf(70, 3720, LIGHT_GREEN)
leaf(1930, 3720, LIGHT_GREEN)
heart(1880, 100, 20, PINK)

# ---------- 顶部 ----------
stroke_text((120, 82), "AI阅卷助手", font(86, True), GREEN, stroke=(255, 255, 255, 255), sw=5)
text((124, 192), "AI Marking Assistant", font(43, True), GREEN)
d.rounded_rectangle((120, 258, 980, 326), radius=34, fill=(255, 255, 255, 230), outline=GREEN, width=3)
text((150, 276), "配置 → 标记 → 批改 → 报告，一看就会！", font(30, True), INK)
draw_mascot()

# ---------- 栏目标题 ----------
stroke_text((130, 405), "01  软件使用 · 4 步完成批改", font(40, True), RED, stroke=CREAM, sw=3)
d.line((130, 470, 930, 470), fill=(*GREEN[:3], 170), width=4)
stroke_text((1070, 405), "02  豆包配置 · 火山方舟示例", font(40, True), GREEN, stroke=CREAM, sw=3)
d.line((1070, 470, 1870, 470), fill=(*RED[:3], 150), width=4)

# ---------- 内容 ----------
lx, lw = 110, 840
ly = 510
left_cards = [
    (1, "前期设置", "gear", GREEN,
     ["① 侧边栏展开「前期设置」，先点「AI 服务商」，启用豆包并填写 API Key 与模型名。",
      "② 进入「模型与规则」：选择工作流 A/B/C，并指定评分模型、OCR 模型与双评模型。",
      "③ 进入「评分标准」：新增或选择第 N 套，填写题干、参考答案、评分点与总分。",
      "④ 进入「答题区域」：准备框选答题区、分值输入框和提交按钮。"],
     ["AI 服务商", "模型与规则", "评分标准", "答题区域"],
     "评分标准按“第 N 套”隔离保存；历史、报告、统计、截图也按套本地保存。"),
    (2, "标记答题区域", "target", GREEN,
     ["① 在阅卷页面点「一键定位」自动识别区域，再逐项手动微调，避免框偏或漏框。",
      "② 依次标记：答题区 → 分值输入框 → 提交按钮；分小题时分值框顺序要和小题顺序一致。",
      "③ 标记过程中侧边栏自动隐藏，完成后回到控制台；设置改动即时生效。"],
     ["一键定位", "手动微调", "分值框顺序"],
     "若翻页检测异常，可暂停后重新标记区域，再继续批改。"),
    (3, "开始批改", "play", ORANGE,
     ["① 把阅卷页面翻到第 1 题，点击「▶ 开始批改」，软件自动截屏并识别/评分。",
      "② A 模式直评图片；B 模式本机 OCR；C 模式云端 OCR；评分后自动填分并提交。",
      "③ 试改模式可在提交前点「纠错」改分并确认；无人值守按倒计时自动提交。",
      "④ 异常时点「⏸ 暂停」处理，处理完恢复；结束点「■ 停止」。"],
     ["▶ 开始批改", "⏸ 暂停", "■ 停止"],
     "状态卡片会显示已批/提交/失败、平均分、最低/最高分与倒计时。"),
    (4, "查看结果", "chart", PURPLE,
     ["① 侧边栏顶部实时查看阅卷统计；点击「阅卷历史」按题号查看记录。",
      "② 历史中点「详情」：左侧答题截图，右侧各小题得分、总分与判定说明。",
      "③ 点击「答题报告」生成汇总报告，可导出 Markdown；无新批改时复用本地报告。",
      "④ 批改日志页可查每题请求、响应与报告；所有本地数据 30 天自动清理。"],
     ["阅卷统计", "阅卷历史", "答题报告", "批改日志"],
     "历史按 sessionId + 题号唯一定位；截图缺失时回退到缩略预览图。"),
]
for i, c in enumerate(left_cards):
    card(lx, ly, lw, 730, *c)
    if i < 3:
        arrow(lx + lw // 2, ly + 730, ly + 760, (*GREEN[:3], 170))
    ly += 760

rx, rw = 1050, 840
ry = 510
right_cards = [
    (1, "注册并实名认证", "cloud", BLUE,
     ["① 打开火山方舟控制台 console.volcengine.com/ark，注册或登录火山引擎账号。",
      "② 点击右上角「认证享权益」，按个人/企业方式完成实名认证。",
      "③ 未实名无法开通模型服务，也无法在费用中心充值；请提前完成。"],
     ["火山方舟控制台", "实名认证"],
     "也可用豆包 App 扫码登录；首次使用豆包账号会自动创建火山引擎主账号。"),
    (2, "开通豆包模型", "gear", GREEN,
     ["① 进入「火山方舟 → 开通管理」，在模型列表中搜索或找到目标 Doubao 模型。",
      "② 本教程以 doubao-seed-2-0-mini-260428 为例，点击该行「开通服务」。",
      "③ 弹窗中勾选「全选」与「自动开通新增模型」，确认授权与开通。",
      "④ 状态变为「已开通」即可调用；新账号一般有免费额度，用完后按量计费。"],
     ["开通管理", "doubao-seed-2-0-mini-260428", "开通服务"],
     "模型 ID 必须照控制台填写；若列表名称不同，以账号实际可用模型为准。"),
    (3, "生成 API Key", "key", ORANGE,
     ["① 左侧菜单进入「API Key 管理」，点击「创建 API Key」。",
      "② 填写名称（如 ai-marker），确认后创建；在列表点眼睛图标显示并立即复制。",
      "③ API Key 仅完整显示一次，请立刻保存到安全位置，不要泄露或写进公开代码。",
      "④ Key 只可访问当前项目下的接入点；主账号最多可创建 50 个 Key。"],
     ["API Key 管理", "创建 API Key", "复制保存"],
     "API Key 地址：console.volcengine.com/ark/region:ark+cn-beijing/apiKey"),
    (4, "服务商充值", "coin", RED,
     ["① 点击右上角头像 →「费用中心」，在首页查看「可用余额」。",
      "② 点击「立即充值」，选择 100～10000 元或自定义金额，确认后用网银支付。",
      "③ 免费额度耗尽后需账户余额或资源包；部分模型开通还要求余额达到指定金额。",
      "④ 充值金额不能直接开票，消费后按账单申请；余额支持原路退回。"],
     ["费用中心", "立即充值", "网银支付"],
     "也可在资源包页面购买对应模型资源包，按实际用量抵扣。"),
    (5, "回填软件并测试", "link", PURPLE,
     ["① 软件侧栏 →「前期设置 → AI 服务商 → 豆包」，点编辑。",
      "② 粘贴 API Key；模型名填写 doubao-seed-2-0-mini-260428（以控制台实际可用为准）。",
      "③ 点「保存」，再点「测试」；显示耗时与模型数量即连接成功。",
      "④ 进入「模型与规则」选定评分模型与工作流，回到侧栏开始批改。"],
     ["API 密钥（Key）", "文本评分模型", "多模态模型"],
     "测试失败时优先检查 Key 是否正确、模型是否开通、账户是否有余额或免费额度。"),
]
for i, c in enumerate(right_cards):
    card(rx, ry, rw, 590, *c)
    if i < 4:
        arrow(rx + rw // 2, ry + 590, ry + 620, (*GREEN[:3], 170))
    ry += 620

# ---------- 底部手绘便签 ----------
fy = 3700
d.rounded_rectangle((130, fy, 1870, fy + 120), radius=30, fill=(255, 255, 255, 240))
dashed_rr((130, fy, 1870, fy + 120), 30, (*RED[:3], 170), width=3, dash=15, gap=10)
stroke_text((165, fy + 18), "模型示例", font(28, True), RED, stroke=CREAM, sw=2)
text((330, fy + 22), "doubao-seed-2-0-mini-260428（开通名称以控制台实际展示为准）", font(24, True), INK)
stroke_text((165, fy + 70), "本地数据", font(28, True), GREEN, stroke=CREAM, sw=2)
text((330, fy + 74), "按评分标准隔离保存  ·  历史 / 报告 / 统计 / 截图统一 30 天自动清理", font(24), INK)
heart(1820, fy + 60, 18, PINK)
leaf(1850, fy + 92, LIGHT_GREEN)

img.save(OUT, quality=95)
print(OUT)
