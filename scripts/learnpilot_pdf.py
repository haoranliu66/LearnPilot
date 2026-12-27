"""Rebuild the two authored, ungraded PDF pages on Windows. Requires ReportLab."""
import os
from pathlib import Path

from reportlab.lib.colors import HexColor
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

target = Path(__file__).resolve().parents[1] / "web/public/learnpilot/linear.pdf"
target.parent.mkdir(parents=True, exist_ok=True)
fonts = Path(os.getenv("WINDIR", "C:/Windows")) / "Fonts"
pdfmetrics.registerFont(TTFont("Hei", str(fonts / "simhei.ttf")))
pdfmetrics.registerFont(TTFont("Song", str(fonts / "simsun.ttc"), subfontIndex=0))
pdf = canvas.Canvas(str(target), pagesize=(640, 764), invariant=True)
pdf.setTitle("一次函数 · 从数表读变化")
pdf.setAuthor("LearnPilot | 自编阅读样章")
ink, teal, gray, orange = "#192F38", "#006D63", "#547078", "#D37733"


def text(x, y, value, size=16, face="Song", color=ink, center=False):
    pdf.setFillColor(HexColor(color))
    pdf.setFont(face, size)
    (pdf.drawCentredString if center else pdf.drawString)(x, 764-y, value)


def line(x, y, x2, y2, color="#CDDEDD", width=1):
    pdf.setLineWidth(width)
    pdf.setStrokeColor(HexColor(color))
    pdf.line(x, 764-y, x2, 764-y2)


def box(x, y, w, h, color="#EEF6F4"):
    pdf.setFillColor(HexColor(color))
    pdf.roundRect(x, 764-y-h, w, h, 6, stroke=0, fill=1)


def heading(n, title, subtitle):
    text(48, 39, "数 学    /    一 次 函 数", 12, "Hei", teal)
    text(500, 39, "自编阅读样章", 12, "Hei", gray)
    line(48, 53, 592, 53)
    line(48, 53, 112, 53, teal, 3)
    text(48, 111, f"0{n}", 36, "Times-Bold", teal)
    text(104, 109, title, 29, "Hei")
    text(49, 152, subtitle)
    line(48, 704, 592, 704)
    text(48, 730, "LearnPilot", 12, "Helvetica-Bold", teal)
    text(320, 732, f"—  {n}  —", 13, "Times-Roman", gray, True)
    text(508, 730, "离线样章", 12, "Hei", gray)


heading(1, "从数表读变化", "同一个函数可以写成式子，也可以列成数表。它们怎样对应？")
box(48, 182, 544, 82)
text(73, 230, "例", 17, "Hei", teal)
text(108, 230, "已知一次函数", 17)
text(320, 233, "y = -2x + 4", 30, "Times-Italic", teal, True)
text(441, 230, "观察它的取值。", 17)
text(48, 311, "取两个不同的自变量", 19, "Hei")
text(48, 346, "分别把 0 和 2 代入式子。先算乘法，再把乘积与 4 相加。")
box(48, 375, 544, 44, "#F0F4F7")
for x, label in zip([138, 320, 502], ["自变量  x", "代入式子", "函数值  y"]):
    text(x, 403, label, 15, "Hei", gray, True)
for i, (x, expr) in enumerate([("0", "-2 × 0 + 4"), ("2", "-2 × 2 + 4")]):
    y = 451 + 52*i
    text(138, y, x, 20, "Times-Roman", ink, True)
    text(320, y, expr, 20, "Times-Roman", ink, True)
    line(469, y+2, 535, y+2, gray)
    line(48, y+19, 592, y+19)
line(229, 377, 229, 522)
line(411, 377, 411, 522)
line(49, 573, 49, 646, orange, 3)
text(67, 588, "想一想", 18, "Hei", orange)
text(67, 622, "从第一行到第二行，x 增加了 2。y 是增加了，还是减少了？")
text(67, 650, "先写下判断，再用右侧的数表核对。")
pdf.showPage()

heading(2, "从表格到坐标", "一对对应的数可以确定平面上的一个点。横坐标在前，纵坐标在后。")
text(48, 208, "由数对确定位置", 19, "Hei")
text(48, 245, "先在横轴上找到 x 的取值，再沿着竖直方向找到 y 对应的高度。")
box(48, 276, 544, 216)
text(76, 324, "怎样读点 P ？", 18, "Hei", teal)
text(76, 366, "从点 P 向两条坐标轴", 16)
text(76, 394, "分别作垂线。沿虚线", 16)
text(76, 422, "可以读出两个坐标。", 16)
for i in range(5):
    line(338+36*i, 306, 338+36*i, 450)
    line(338, 306+36*i, 518, 306+36*i)
line(322, 450, 538, 450, gray, 1.5)
line(338, 466, 338, 293, gray, 1.5)
for d in (-1, 1):
    line(538, 450, 529, 450+d*4, gray, 1.5)
    line(338, 293, 338+d*4, 302, gray, 1.5)
pdf.setDash(4, 3)
line(338, 378, 374, 378, teal, 2)
line(374, 378, 374, 450, teal, 2)
pdf.setDash()
pdf.setFillColor(HexColor(orange))
pdf.circle(374, 764-378, 5, stroke=0, fill=1)
for x, y, label in [(386, 369, "P"), (545, 455, "x"), (315, 305, "y"), (319, 468, "O"), (370, 469, "1"), (319, 383, "2")]:
    text(x, y, label, 17, "Times-Italic")
text(48, 542, "回到上一页的数表", 19, "Hei")
text(48, 581, "如果某个点的横坐标是 0，它会落在哪条坐标轴上？")
text(48, 615, "如果换成纵坐标是 0，位置又有什么不同？")
text(48, 667, "提示　可以用两行数据分别画点，检查横、纵坐标的顺序。", 14, "Hei", teal)
pdf.showPage()
pdf.save()
