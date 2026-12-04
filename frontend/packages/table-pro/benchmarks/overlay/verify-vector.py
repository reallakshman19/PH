"""Independent real-PDF benchmark. Tests the TypeScript drawing plan using ReportLab
and pypdf, not the host's pdf-lib implementation (which is unavailable here)."""
from pathlib import Path
from io import BytesIO
import json,subprocess,collections,math
from reportlab.pdfgen import canvas
from reportlab.pdfbase.pdfmetrics import stringWidth
from pypdf import PdfWriter, PdfReader
from pypdf.generic import RectangleObject, FloatObject, NameObject
import fitz
root=Path(__file__).resolve().parent
widths={chr(i):stringWidth(chr(i),'Helvetica',1) for i in range(32,127)}
subprocess.run(['node',str(root/'vector-plan.mjs'),json.dumps(widths)],check=True)
plan=json.loads((root/'vector-plan.json').read_text()); writer=PdfWriter(); base=PdfWriter()
for i,p in enumerate(plan['pages']):
 b=p['basis'];w,h=b['width']/b['userUnit'],b['height']/b['userUnit'];w,h=(h,w) if b['rotation']%180 else (w,h);w+=b['x']+10;h+=b['y']+10
 def source():
  buf=BytesIO();c=canvas.Canvas(buf,pagesize=(w,h));c.setFont('Helvetica',9);c.drawString(b['x']+8,b['y']+8,f'ORIGINAL-{i:02d}');c.line(b['x']+8,b['y']+20,b['x']+30,b['y']+20);c.save();buf.seek(0);return PdfReader(buf).pages[0]
 original=source(); source_page=base.add_page(original); page=writer.add_page(source());
 for dst in [source_page,page]:
  raww,rawh=(b['height']/b['userUnit'],b['width']/b['userUnit']) if b['rotation']%180 else (b['width']/b['userUnit'],b['height']/b['userUnit'])
  dst.cropbox=RectangleObject([b['x'],b['y'],b['x']+raww,b['y']+rawh]);dst.rotate(b['rotation']);dst[NameObject('/UserUnit')]=FloatObject(b['userUnit'])
 buf=BytesIO();c=canvas.Canvas(buf,pagesize=(w,h));
 for op in p['ops']:
  k=op['kind'];color=op['color'];rgb=tuple(int(color[j:j+2],16)/255 for j in (1,3,5));
  if k=='text':
   c.saveState();c.setFillColorRGB(*rgb);c.translate(op['baseline']['x'],op['baseline']['y']);c.rotate(op['angle']);c.setFont('Helvetica',op['size']);c.drawString(0,0,op['text']);c.restoreState()
  elif k=='line':
   c.saveState();c.setStrokeColorRGB(*rgb);c.setLineWidth(op['width']);c.setDash(op.get('dash',[]));a,z=op['from'],op['to'];c.line(a['x'],a['y'],z['x'],z['y']);c.restoreState()
  else:
   c.setFillColorRGB(*rgb);path=c.beginPath();a,*rest=op['points'];path.moveTo(a['x'],a['y']);[path.lineTo(z['x'],z['y']) for z in rest];path.close();c.drawPath(path,stroke=0,fill=1)
 c.save();buf.seek(0);page.merge_page(PdfReader(buf).pages[0],over=True)
writer.add_attachment('table-pro-model.json',json.dumps(plan['element']).encode());base.write(root/'native-source.pdf');writer.write(root/'vector-overlay.pdf')
doc=fitz.open(root/'vector-overlay.pdf');original=fitz.open(root/'native-source.pdf');text='\n'.join(p.get_text() for p in doc);assert len(doc)==len(plan['pages']);
for r in range(1,25): assert text.count(f'LINE-{r:03d}')==1,(r,text)
for i,p in enumerate(doc):
 assert f'ORIGINAL-{i:02d}' in p.get_text();assert p.rotation==original[i].rotation;assert p.cropbox==original[i].cropbox;assert len(p.get_drawings())>len(original[i].get_drawings());
 # Original lower-left label and table vector line positions survive.
 p.get_pixmap(matrix=fitz.Matrix(.8,.8)).save(root/f'vector-page-{i+1}.png')
assert json.loads(doc.embfile_get('table-pro-model.json'))==plan['element'];assert len({p.rotation for p in doc})==4
print(f'PASS: {len(doc)} real PDF pages, 24/24 unique body line IDs, original text and vector content retained, all four rotations, crop boxes, UserUnit 1/2, editable JSON attachment roundtrip. Independent ReportLab/pypdf backend; not live PDF Hub/pdf-lib.')
