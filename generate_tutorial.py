# -*- coding: utf-8 -*-
"""生成单张图文使用教程 PNG（AI阅卷助手 × 豆包/火山方舟），详细版。"""
from PIL import Image, ImageDraw, ImageFont
import math

W, H = 2000, 3900
OUT = r"F:\AI自动阅卷2\AI阅卷助手-使用教程.png"

FONT_REG = r"C:\Windows\Fonts\msyh.ttc"
FONT_BOLD = r"C:\Windows\Fonts\msyhbd.ttc"


def font(size, bold=False):
    return ImageFont.truetype(FONT_BOLD if bold else FONT_REG, size)


img = Image.new("RGB", (W, H), "#F4F7FB")
d = ImageDraw.Draw(img, "RGBA")

# ---------- 背景渐变 ----------
for y in range(H):
    t = y / H
    d.line([(0, y), (W, y)], fill=(int(243 - 12 * t), int(247 - 9 * t), int(253 - 5 * t), 255))


def rr(box, radius, fill, outline=None, width=1, shadow=True):
    x1, y1, x2, y2 = box
    if shadow:
        d.rounded_rectangle((x1 + 5, y1 + 9, x2 + 5, y2 + 9), radius=radius, fill=(15, 23, 42, 25))
    d.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)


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
        d.ellipse((x, y + 11, x + 8, y + 19), fill=bullet)
        tx = x + 22
    else:
        tx = x
    for line in wrap(s, f, max_w - (22 if bullet else 0)):
        text((tx, y), line, f, fill)
        y += line_h
    return y


def icon(cx, cy, kind, color):
    r = 17
    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=color)
    white = (255, 255, 255, 255)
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


def chip(x, y, label, accent, fill=(238, 244, 255, 255), txt=(37, 64, 110, 255), size=22):
    f = font(size, True)
    w = d.textbbox((0, 0), label, font=f)[2] + 28
    rr((x, y, x + w, y + 46), 14, fill, outline=(*accent[:3], 70), shadow=False)
    text((x + 14, y + 10), label, f, txt)
    return x + w + 12


def card(x, y, w, h, num, title, icon_kind, accent, details, chips=None, note=None):
    rr((x, y, x + w, y + h), 26, (255, 255, 255, 255), outline=(220, 228, 240, 255))
    d.rounded_rectangle((x, y, x + 12, y + h), radius=6, fill=accent)
    icon(x + 64, y + 60, icon_kind, accent)
    text((x + 104, y + 31), f"STEP {num:02d}", font(19, True), accent)
    text((x + 104, y + 57), title, font(35, True), (22, 32, 54, 255))

    yy = y + 132
    body_font = font(24)
    for line in details:
        yy = paragraph(x + 40, yy, line, body_font, (62, 78, 102, 255), w - 82, 40, bullet=accent)
        yy += 8

    if chips:
        yy += 10
        cx = x + 40
        row_y = yy
        for c in chips:
            nx = chip(cx, row_y, c, accent)
            if nx > x + w - 150:
                row_y += 58
                cx = x + 40
                nx = chip(cx, row_y, c, accent)
            cx = nx
        yy = row_y + 66

    if note:
        ny = y + h - 84
        rr((x + 34, ny, x + w - 34, ny + 58), 14, (244, 248, 254, 255), shadow=False)
        text((x + 50, ny + 14), note, font(21), (94, 110, 134, 255))


def arrow(x, y1, y2, color):
    d.line((x, y1, x, y2 - 12), fill=color, width=4)
    d.polygon([(x - 9, y2 - 14), (x + 9, y2 - 14), (x, y2)], fill=color)


# ---------- 顶部横幅 ----------
banner_h = 370
for y in range(banner_h):
    t = y / banner_h
    d.rectangle((0, y, W, y), fill=(int(13 + 20 * t), int(31 + 36 * t), int(70 + 52 * t), 255))
d.ellipse((1500, -100, 1810, 210), fill=(255, 255, 255, 18))
d.ellipse((1660, 120, 1940, 400), fill=(255, 255, 255, 12))
d.ellipse((90, 220, 360, 490), fill=(255, 255, 255, 10))

text((120, 88), "AI阅卷助手", font(82, True), (255, 255, 255, 255))
text((122, 190), "快速上手 · 详细图文教程", font(40, True), (150, 205, 255, 255))
text((124, 260), "从豆包开通到自动阅卷，一张图看懂全部操作", font(30), (214, 228, 248, 255))
rr((1390, 130, 1860, 238), 22, (255, 255, 255, 28), outline=(255, 255, 255, 90), shadow=False)
text((1450, 150), "示例模型：doubao-seed-2-0-mini-260428", font(25, True), (255, 255, 255, 255))
text((1450, 190), "推荐模式 A：多模态直评，适合手写主观题", font(22), (210, 226, 250, 255))

# ---------- 栏目标题 ----------
y = 410
rr((110, y, 950, y + 82), 22, (225, 236, 255, 255), shadow=False)
text((142, y + 20), "01  软件使用 · 4 步完成批改", font(38, True), (32, 78, 160, 255))
rr((1050, y, 1890, y + 82), 22, (226, 247, 240, 255), shadow=False)
text((1082, y + 20), "02  豆包配置 · 火山方舟示例", font(38, True), (18, 126, 88, 255))

# ---------- 左栏 ----------
lx, lw = 110, 840
ly = 530
left_cards = [
    (1, "前期设置", "gear", (58, 112, 230, 255),
     ["① 侧边栏展开「前期设置」，先点「AI 服务商」，启用豆包并填写 API Key 与模型名。",
      "② 进入「模型与规则」：选择工作流 A/B/C，并指定评分模型、OCR 模型与双评模型。",
      "③ 进入「评分标准」：新增或选择第 N 套，填写题干、参考答案、评分点与总分。",
      "④ 进入「答题区域」：准备框选答题区、分值输入框和提交按钮。"],
     ["AI 服务商", "模型与规则", "评分标准", "答题区域"],
     "评分标准按“第 N 套”隔离保存；历史、报告、统计、截图也按套本地保存。"),
    (2, "标记答题区域", "target", (24, 162, 140, 255),
     ["① 在阅卷页面点「一键定位」自动识别区域，再逐项手动微调，避免框偏或漏框。",
      "② 依次标记：答题区 → 分值输入框 → 提交按钮；分小题时分值框顺序要和小题顺序一致。",
      "③ 标记过程中侧边栏自动隐藏，完成后回到控制台；设置改动即时生效。"],
     ["一键定位", "手动微调", "分值框顺序"],
     "若翻页检测异常，可暂停后重新标记区域，再继续批改。"),
    (3, "开始批改", "play", (238, 138, 32, 255),
     ["① 把阅卷页面翻到第 1 题，点击「▶ 开始批改」，软件自动截屏并识别/评分。",
      "② A 模式直评图片；B 模式本机 OCR；C 模式云端 OCR；评分后自动填分并提交。",
      "③ 试改模式可在提交前点「纠错」改分并确认；无人值守按倒计时自动提交。",
      "④ 异常时点「⏸ 暂停」处理，处理完恢复；结束点「■ 停止」。"],
     ["▶ 开始批改", "⏸ 暂停", "■ 停止"],
     "状态卡片会显示已批/提交/失败、平均分、最低/最高分与倒计时。"),
    (4, "查看结果", "chart", (126, 80, 210, 255),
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
        arrow(lx + lw // 2, ly + 730, ly + 760, (170, 188, 214, 255))
    ly += 760

# ---------- 右栏 ----------
rx, rw = 1050, 840
ry = 530
right_cards = [
    (1, "注册并实名认证", "cloud", (58, 112, 230, 255),
     ["① 打开火山方舟控制台 console.volcengine.com/ark，注册或登录火山引擎账号。",
      "② 点击右上角「认证享权益」，按个人/企业方式完成实名认证。",
      "③ 未实名无法开通模型服务，也无法在费用中心充值；请提前完成。"],
     ["火山方舟控制台", "实名认证"],
     "也可用豆包 App 扫码登录；首次使用豆包账号会自动创建火山引擎主账号。"),
    (2, "开通豆包模型", "gear", (24, 162, 140, 255),
     ["① 进入「火山方舟 → 开通管理」，在模型列表中搜索或找到目标 Doubao 模型。",
      "② 本教程以 doubao-seed-2-0-mini-260428 为例，点击该行「开通服务」。",
      "③ 弹窗中勾选「全选」与「自动开通新增模型」，确认授权与开通。",
      "④ 状态变为「已开通」即可调用；新账号一般有免费额度，用完后按量计费。"],
     ["开通管理", "doubao-seed-2-0-mini-260428", "开通服务"],
     "模型 ID 必须照控制台填写；若列表名称不同，以账号实际可用模型为准。"),
    (3, "生成 API Key", "key", (238, 138, 32, 255),
     ["① 左侧菜单进入「API Key 管理」，点击「创建 API Key」。",
      "② 填写名称（如 ai-marker），确认后创建；在列表点眼睛图标显示并立即复制。",
      "③ API Key 仅完整显示一次，请立刻保存到安全位置，不要泄露或写进公开代码。",
      "④ Key 只可访问当前项目下的接入点；主账号最多可创建 50 个 Key。"],
     ["API Key 管理", "创建 API Key", "复制保存"],
     "API Key 地址：console.volcengine.com/ark/region:ark+cn-beijing/apiKey"),
    (4, "服务商充值", "coin", (214, 70, 92, 255),
     ["① 点击右上角头像 →「费用中心」，在首页查看「可用余额」。",
      "② 点击「立即充值」，选择 100～10000 元或自定义金额，确认后用网银支付。",
      "③ 免费额度耗尽后需账户余额或资源包；部分模型开通还要求余额达到指定金额。",
      "④ 充值金额不能直接开票，消费后按账单申请；余额支持原路退回。"],
     ["费用中心", "立即充值", "网银支付"],
     "也可在资源包页面购买对应模型资源包，按实际用量抵扣。"),
    (5, "回填软件并测试", "link", (126, 80, 210, 255),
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
        arrow(rx + rw // 2, ry + 590, ry + 620, (170, 188, 214, 255))
    ry += 620

# ---------- 底部提示 ----------
fy = 3700
rr((110, fy, 1890, fy + 130), 24, (18, 34, 66, 255), shadow=False)
text((145, fy + 22), "模型示例", font(30, True), (120, 190, 255, 255))
text((300, fy + 22), "doubao-seed-2-0-mini-260428（开通名称以控制台实际展示为准）", font(24), (218, 232, 250, 255))
text((145, fy + 78), "本地数据", font(30, True), (120, 190, 255, 255))
text((300, fy + 78), "按评分标准隔离保存  ·  历史 / 报告 / 统计 / 截图统一 30 天自动清理", font(24), (218, 232, 250, 255))

img.save(OUT, quality=95)
print(OUT)
