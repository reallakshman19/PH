from pathlib import Path
from playwright.sync_api import sync_playwright,expect
import os,json
root=Path(__file__).resolve().parents[1]
with sync_playwright() as p:
 b=p.chromium.launch(executable_path=os.environ.get('CHROMIUM','/usr/bin/chromium'),args=['--no-sandbox']);page=b.new_page(accept_downloads=True);errors=[];requests=[];page.on('pageerror',lambda e:errors.append(str(e)))
 # Serve exact offline artifact at an isolated intercepted origin (no network server needed).
 def route(r):
  if r.request.url=='https://table-pro.test/':r.fulfill(status=200,content_type='text/html',body=(root/'table-pro-offline.html').read_text())
  else:requests.append(r.request.url);r.abort()
 page.route('**/*',route);inline=os.environ.get('TABLE_PRO_INLINE')=='1'
 if inline:page.set_content((root/'table-pro-offline.html').read_text())
 else:page.goto('https://table-pro.test/')
 payload='''<table><colgroup><col style="width:130px"><col style="width:80px"><col style="width:95px"></colgroup><thead><tr><th colspan="3">DESIGN &amp; DATA</th></tr></thead><tbody><tr><td rowspan="2">P-001</td><td style="text-align:right;background-color:#eeeeee"><b>25</b><sup>2</sup><br>MPa</td><td><img src="https://invalid.test/image" alt="image label"><script>throw Error('bad')</script></td></tr><tr><td>001</td><td>=1+1</td></tr></tbody></table>'''
 page.locator('#file').set_input_files({'name':'engineering.html','mimeType':'text/html','buffer':payload.encode()})
 expect(page.locator('td[data-row="0"][data-col="0"]')).to_have_attribute('colspan','3');expect(page.locator('td[data-row="1"][data-col="0"]')).to_have_attribute('rowspan','2');expect(page.locator('td[data-row="1"][data-col="1"]')).to_have_text('252\nMPa');expect(page.locator('td[data-row="1"][data-col="2"]')).to_have_text('image label');expect(page.locator('td[data-row="2"][data-col="1"]')).to_have_text('001');assert not requests,requests
 with page.expect_download() as dl:page.locator('#htmlExport').click()
 html=Path(dl.value.path()).read_bytes();assert b'colspan="3"' in html and b'rowspan="2"' in html and b'vertical-align:super' in html and b'<script>' not in html
 page.locator('#file').set_input_files({'name':'roundtrip.html','mimeType':'text/html','buffer':html});expect(page.locator('td[data-row="2"][data-col="2"]')).to_have_text('=1+1');expect(page.locator('td[data-row="1"][data-col="1"]')).to_have_text('252\nMPa');expect(page.locator('td[data-row="1"][data-col="1"] span').nth(1)).to_have_css('vertical-align','super')
 page.locator('td[data-row="2"][data-col="1"]').click();page.locator('#editor').fill('009');page.locator('#apply').click();expect(page.locator('td[data-row="2"][data-col="1"]')).to_have_text('009')
 if not inline:
  page.wait_for_function('''async()=>{const db=await new Promise((res,rej)=>{let q=indexedDB.open('table-pro-recovery',1);q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});const found=await new Promise((res,rej)=>{let q=db.transaction('snapshots').objectStore('snapshots').get('active');q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)});db.close();return found?.json.includes('009')}''')
  page.evaluate('localStorage.clear()');page.reload();expect(page.locator('td[data-row="2"][data-col="1"]')).to_have_text('009');expect(page.locator('#status')).to_contain_text('Local recovery restored')
 assert not errors,errors;assert not requests,requests
 print('Chromium v0.4 PASS: HTML import/export/reimport, spans, rich runs, line breaks, literal formula and leading zeros, inert source markup; no JS errors or external requests.'+(' IndexedDB reload not exercised in inline mode.' if inline else ' IndexedDB commit and reload passed.'));b.close()
