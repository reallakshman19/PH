"""Deterministic, synthetic-only test document; requires Pillow, ReportLab, DejaVu Sans."""
import csv
import hashlib
import io
import json
import os
import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from reportlab.lib import colors
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

HERE = Path(__file__).resolve().parent
PUBLIC = HERE.parents[1] / 'public' / 'benchmarks'
FONT = Path(os.environ.get('DEJAVU_FONT_DIR', '/usr/share/fonts/truetype/dejavu'))
for face, file in [('Regular', 'DejaVuSans.ttf'), ('Bold', 'DejaVuSans-Bold.ttf')]:
    pdfmetrics.registerFont(TTFont(face, str(FONT / file)))

W, H = 842, 595
INK = '#142738'
TEAL = '#057782'
PDF = PUBLIC / 'docplane-benchmark-r01.pdf'
c = Canvas(str(PDF), pagesize=(W, H), invariant=1, pageCompression=1)
c.setTitle('DocPlane Benchmark R01')
c.setAuthor('DocPlane')
pages = []


def txt(x, y, s, size=11, bold=False, fill=INK):
    c.setFillColor(colors.HexColor(fill))
    c.setFont('Bold' if bold else 'Regular', size)
    c.drawString(x, H-y, s)


def line(x1, y1, x2, y2, width=1, dashed=False, color=INK):
    c.setStrokeColor(colors.HexColor(color))
    c.setLineWidth(width)
    c.setDash([5, 4] if dashed else [])
    c.line(x1, H-y1, x2, H-y2)
    c.setDash([])


def dot(x, y, radius=3, fill=True):
    c.setStrokeColor(colors.HexColor(INK))
    c.setFillColor(colors.HexColor(INK))
    c.circle(x, H-y, radius, stroke=1, fill=int(fill))


def frame(x, y, w, h):
    c.setStrokeColor(colors.HexColor('#9AB3BE'))
    c.setLineWidth(.6)
    c.rect(x, H-y-h, w, h, stroke=1, fill=0)


def header(n, label, detail):
    txt(42, 42, 'DOCPLANE   /   BENCHMARK LAB', 11, True, TEAL)
    txt(42, 79, label, 23, True)
    txt(42, 104, detail, 10)
    line(42, 122, 800, 122, .7, color='#9AB3BE')
    line(42, 551, 800, 551, .7, color='#9AB3BE')
    txt(42, 572, 'R01  •  SYNTHETIC FIXTURE  •  NOT FOR ENGINEERING USE', 9, True, TEAL)
    txt(753, 572, f'{n} / 8', 9)
    pages.append({'page': n, 'label': label, 'regions': []})


def region(id_, tool, box, expected):
    pages[-1]['regions'].append({'id': id_, 'tool': tool, 'boxPt': box, 'expected': expected})


def raster(box, render, degraded=False):
    x, y, w, h = box
    scale = 3
    size = (w * scale, h * scale)
    im = Image.new('RGB', size, '#f6f7f4' if degraded else '#ffffff')
    if degraded:
        rng = random.Random(718)
        px = im.load()
        for yy in range(size[1]):
            for xx in range(size[0]):
                v = max(207, min(254, 246 - xx * 18 // size[0] + rng.randrange(-7, 8)))
                px[xx, yy] = (v, min(255, v+1), max(0, v-2))
    d = ImageDraw.Draw(im)
    def text(xx, yy, string, sz=12, bold=False):
        d.text((int(xx*scale), int(yy*scale)), string, fill='#42484b' if degraded else '#111820',
               font=ImageFont.truetype(str(FONT / ('DejaVuSans-Bold.ttf' if bold else 'DejaVuSans.ttf')), sz*scale), anchor='lt')
    def rule(x1, y1, x2, y2):
        d.line((x1*scale, y1*scale, x2*scale, y2*scale), '#25333b', width=3)
    render(text, rule)
    if degraded:
        im = im.rotate(1.35, resample=Image.Resampling.BICUBIC, fillcolor='#e3e5e1')
        encoded = io.BytesIO()
        im.save(encoded, format='JPEG', quality=77, subsampling=0, optimize=True)
        encoded.seek(0)
        im = encoded
    c.drawImage(ImageReader(im), x, H-y-h, w, h)


OCR_CLEAN = [
    ['FIELD NOTE A', 'Record the pressure at station PS-0017.', 'The reading was −0.35 kPa.', 'Keep the 6.2 mm clearance unchanged.'],
    ['FIELD NOTE B', 'Record the bore: ⌀168.3 mm.', 'Check the temperature change: ΔT = 12.5 °C.', 'The reading at 08:05 was 0.0040 MPa.'],
]
OCR_HARD = [
    ['OBSERVATIONS', 'Entry 01: 6.2 h, not 62 h.', 'Entry 02: −9.77 m/s².', 'Entry 03: 11.2 km/s.'],
    ['CALCULATION', 'Use ΔP = 0.035 kPa.', 'The reference bore is ⌀21.30 mm.', 'The printed expression is GM/r².'],
]


def scan_notes(n, columns, difficult):
    header(n, 'OCR / ' + ('skew and uneven contrast' if difficult else 'clean scan'),
           'Engg → Region based OCR. Select each text column, then compare the numeric fields and symbols.')
    box = [76, 154, 690, 278]
    def paint(t, _):
        for x, group in zip([25, 365], columns):
            for i, s in enumerate(group):
                t(x, 26+i*48, s, 14 if i else 17, not i)
    raster(box, paint, difficult)
    region('OCR-LEFT', 'ocr', [80, 162, 333, 252], {'lines': columns[0]})
    region('OCR-RIGHT', 'ocr', [419, 162, 340, 252], {'lines': columns[1]})
    txt(76, 469, 'Compare punctuation, leading zeros, decimal places, units, and reading order.', 11, True)
    c.showPage()


def schematic(x, y, s=1):
    def l(a,b,d,e,w=2,dash=False):
        line(x+a*s, y+b*s, x+d*s, y+e*s, w, dash)
    l(0, 80, 300, 80)
    l(105, 80, 105, 156)
    dot(x+105*s, y+80*s, 4)
    l(224, 16, 224, 143, .85, True)
    txt(x, y+12*s, 'P-01   PROCESS', 9, True)
    txt(x+227*s, y+28*s, 'S-01', 8)


scan_notes(1, OCR_CLEAN, False)
scan_notes(2, OCR_HARD, True)

header(3, 'Canvas V3 / schematic and scaled plan',
       'Port separately: Schematic (no scale) on the left, Plan + centerline on the right.')
frame(49, 151, 371, 337)
frame(436, 151, 357, 337)
txt(65, 179, 'A / PROCESS SCHEMATIC • NTS', 12, True)
schematic(75, 225)
txt(65, 457, 'Solid branch with dot; dashed signal without dot.', 10)
txt(454, 179, 'B / SCALED PLAN • mm', 12, True)
for a,b,d,e in [(480,266,680,266),(680,266,680,386),(680,386,760,386)]:
    line(a,b,d,e,2.6)
line(480,236,680,236,.65)
for x in [480,680]: line(x,228,x,259,.65)
txt(541, 229, '1000  CONTROL', 10)
line(645,266,645,386,.65)
txt(570, 339, '600  CHECK', 10)
txt(454, 456, 'Calibrate on 1000 mm; validate with the 600 mm check.', 10)
region('CANVAS-SCHEMATIC','canvas',[50,195,367,232],
       {'requiredProcessJunctions': [{'pointPt':[180,305],'degree':3}], 'forbiddenJunctions':[[299,305]], 'physicalLength':None})
region('CANVAS-PLAN','canvas',[439,191,348,236],
       {'controlMm':1000,'holdoutMm':600,'mmPerPt':5,'pathMm':[1000,600,400], 'totalMm':2000})
c.showPage()

header(4, 'Canvas V3 / dimensioned isometric',
       'Select the complete drawing including written dimensions. Visible geometry is not a scale reference.')
txt(75, 162, 'ISO P-02   |   mm   |   DO NOT SCALE', 13, True)
for a,b,d,e in [(125,373,326,257),(326,257,470,340),(470,340,470,437)]:
    line(a,b,d,e,2.8)
for a,b,d,e in [(101,332,302,216),(101,332,125,373),(302,216,326,257),
                 (351,216,495,299),(351,216,326,257),(495,299,470,340)]:
    line(a,b,d,e,.7)
txt(181, 261, '337', 12, True)
txt(423, 249, '810', 12, True)
line(528, 340, 528, 437,.7)
line(475,340,535,340,.7)
line(475,437,535,437,.7)
txt(540, 393, '240', 12, True)
line(660, 208, 774, 274, .8, True)
txt(641, 301, 'Unrelated drafting line', 9)
region('CANVAS-ISO','canvas',[77,172,708,302],
       {'printedSpanMm': [337,810,240], 'spanEndpointsPt': [[[125,373],[326,257]],[[326,257],[470,340]],[[470,340],[470,437]]],
        'forbidden': ['derive lengths from screen scale','use the unrelated drafting line as pipe']})
c.showPage()

header(5, 'Canvas V3 / rack and pipe sections',
       'Separate symbol locations from physical wall geometry. Rings are only a pipe cut when the region tells you so.')
frame(55,151,493,334)
frame(563,151,223,334)
txt(73, 178, 'A / RACK SYMBOLS • NO PIPE SIZES', 12, True)
line(105,225,105,445,2)
line(500,225,500,445,2)
line(105,302,500,302,2)
line(105,405,500,405,2)
top = [156,220,280,351,429]
bottom = [175,260,343,431]
for x in top: dot(x,273,12,False)
for x in bottom: dot(x,376,15,False)
txt(128, 327, 'UTILITY LEVEL', 10)
txt(128, 430, 'PROCESS LEVEL', 10)
txt(577, 178, 'B / CONFIRMED CUT', 12, True)
dot(668,304,48,False)
dot(668,304,39,False)
txt(586, 395, 'OD 120 mm / ID 97.5 mm', 10)
txt(586, 415, 'Wall 11.25 mm', 10, True)
region('CANVAS-RACK','canvas',[63,202,472,245],
       {'circleCentersPt':[[x,273] for x in top]+[[x,376] for x in bottom],
        'pipeODmm':None,'pipeIDmm':None,'wallMm':None,'note':'Rack location is a capability probe, not a claim of current support.'})
region('CANVAS-SECTION','canvas',[572,204,207,233],
       {'centerPt':[668,304],'outerRadiusPt':48,'innerRadiusPt':39,'userCalibrationMmPerPt':1.25,
        'outerDiameterMm':120,'innerDiameterMm':97.5,'wallMm':11.25,'requiresConfirmedCut':True})
c.showPage()

HEAD = ['Tag','Service','NPS','Qty','Length','Mass','Pressure','Temp','Spec','Rev','Status','Note']
ROWS = [
    ['PS-0001','Steam','002','01','0.0040','12.350','-0.35','145.5','A-106','00','OK',''],
    ['PS-0002','Water','006','04','1234.56789','0.03250','6.2','20','B-01','02','HOLD','North'],
    ['PS-0003','Drain','010','02','0.123456789','4.000','0','-12.5','CL-150','03','OK','East, A'],
    ['PS-0040','Air','004','03','','1.25','12.50','2.05','C-07','01','CHECK','Zone 2'],
]
TABLE = [['ENGINEERING LINE LIST'] + ['']*11, HEAD, *ROWS]
WIDTH = [77,70,38,34,91,67,63,49,65,35,65,81]
BOX = [53, 178, sum(WIDTH), 174]


def table(text, rule):
    bounds = [0]
    for w in WIDTH: bounds.append(bounds[-1] + w)
    for row in range(len(TABLE)+1):
        rule(0, row*29, bounds[-1], row*29)
    for i,x in enumerate(bounds):
        rule(x, 0 if i in (0,len(bounds)-1) else 29, x, 174)
    for r,row in enumerate(TABLE):
        for j,s in enumerate(row):
            if s: text(bounds[j]+5, r*29+8, s, 9, r<2)


for n, is_scan in [(6,False),(7,True)]:
    header(n, 'Table Pro / ' + ('image-only grid' if is_scan else 'native PDF grid'),
           'Engg → Region based OCR → Ruled table. Select the entire grid including its merged title.')
    box = [43,168,BOX[2]+20,194]
    if is_scan:
        raster(box, lambda t,r:table(lambda x,y,*a:t(x+10,y+10,*a),lambda a,b,d,e:r(a+10,b+10,d+10,e+10)))
    else:
        table(lambda x,y,s,sz,b:txt(BOX[0]+x,BOX[1]+y+7,s,sz,b),
              lambda a,b,d,e:line(BOX[0]+a,BOX[1]+b,BOX[0]+d,BOX[1]+e,.85))
    txt(53, 403, 'Length: mm     Mass: kg     Pressure: kPa     Temperature: °C', 10, True)
    txt(53, 429, 'Checks: blank cell ≠ zero; 002 and 0.0040 are exact text; title appears once.', 10)
    region('TABLE-SCAN' if is_scan else 'TABLE-NATIVE','table',box,
           {'rows':6,'columns':12,'mergedCells':[{'row':1,'column':1,'rowSpan':1,'columnSpan':12}],
            'expectedCsv':'line-list.csv','doNotFoldHeadersByDefault':True})
    c.showPage()

header(8, 'Mixed sheet / three independent regions',
       'Try all three tools without switching PDFs. Save the project, reopen, and check each result independently.')
txt(53, 152, 'A / CONVERT TO CANVAS', 11, True, TEAL)
schematic(57, 167, .79)
txt(457, 152, 'B / REGION BASED OCR', 11, True, TEAL)
mixed = ['Read port PS-0040.', 'Test pressure: −0.35 kPa.', 'Hold time: 6.2 h.']
raster([444,166,329,130], lambda t,_:[t(10,12+i*33,s,13) for i,s in enumerate(mixed)])
txt(53, 330, 'C / RULED TABLE → EDITABLE WRITER TABLE', 11, True, TEAL)
materials = [['Item','Qty','Mass kg','Tag'],['Equal tee','02','12.350','MT-001'],['Flange','01','0.0040','MT-002'],
             ['Valve','01','4.000','MT-003']]
for j,y in enumerate(range(351,492,35)):
    line(54,y,785,y,.9)
    if j == len(materials): continue
    for i,s in enumerate(materials[j]): txt([66,286,409,590][i], y+22,s,11,not j)
for x in [54,273,395,574,785]: line(x,351,x,491,.9)
region('MIX-CANVAS','canvas',[52,163,340,132],
       {'requiredProcessJunctions':[{'pointPt':[139.95,230.2],'degree':3}],'forbiddenJunctions':[[233.96,230.2]]})
region('MIX-OCR','ocr',[444,166,329,130],{'lines':mixed})
region('MIX-TABLE','table',[51,348,737,146],{'rows':4,'columns':4,'expectedCsv':'materials.csv'})
c.showPage()

c.save()
for file, rows in [('line-list.csv',TABLE),('materials.csv',materials)]:
    buf = io.StringIO(newline='')
    csv.writer(buf,lineterminator='\n').writerows(rows)
    (HERE/file).write_text(buf.getvalue(),encoding='utf-8')
manifest = {'schema':1,'fixture':'DocPlane Benchmark R01','kind':'synthetic','pdfSha256':hashlib.sha256(PDF.read_bytes()).hexdigest(),
            'pageSizePt':[W,H],'coordinateSystem':'PDF points from top-left, boxes are x,y,width,height','pages':pages}
(HERE/'expected.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
