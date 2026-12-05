from pathlib import Path
from playwright.sync_api import sync_playwright,expect
import os,json
root=Path(__file__).resolve().parents[1]
with sync_playwright() as p:
 b=p.chromium.launch(executable_path=os.environ.get('CHROMIUM','/usr/bin/chromium'),args=['--no-sandbox']);page=b.new_page(accept_downloads=True);errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
 page.set_content((root/'table-pro-offline.html').read_text())
 page.locator('#reconstructionFile').set_input_files(str(root/'benchmarks/reconstruction/engineering-table.geometry.json'))
 expect(page.locator('td[data-row="0"][data-col="0"]')).to_have_attribute('colspan','4')
 expect(page.locator('td[data-row="1"][data-col="0"]')).to_have_attribute('rowspan','2')
 expect(page.locator('td[data-row="1"][data-col="1"]')).to_have_attribute('colspan','3')
 expect(page.locator('td[data-row="4"][data-col="2"]')).to_have_text('25')
 page.locator('td[data-row="4"][data-col="2"]').click();page.locator('#editor').fill('26');page.locator('#apply').click();expect(page.locator('td[data-row="4"][data-col="2"]')).to_have_text('26')
 page.locator('#undo').click();expect(page.locator('td[data-row="4"][data-col="2"]')).to_have_text('25');page.locator('#redo').click();expect(page.locator('td[data-row="4"][data-col="2"]')).to_have_text('26')
 with page.expect_download() as dl:page.locator('#save').click()
 saved=Path(dl.value.path()).read_bytes();page.locator('#file').set_input_files({'name':'reconstructed.tablepro','mimeType':'application/json','buffer':saved});expect(page.locator('td[data-row="4"][data-col="2"]')).to_have_text('26')
 payload={'kind':'indexed-table','rows':2,'columns':2,'cells':[{'row':0,'column':0,'colSpan':2,'text':'Header'},{'row':1,'column':0,'text':'2S','confidence':0.01},{'row':0,'column':1,'text':'conflict'}]}
 page.locator('#reconstructionFile').set_input_files({'name':'ocr.json','mimeType':'application/json','buffer':json.dumps(payload).encode()});expect(page.locator('td[data-row="1"][data-col="0"]')).to_have_text('2S');expect(page.locator('#recovery')).to_be_visible();expect(page.locator('#save')).to_be_enabled();expect(page.locator('#csv')).to_be_enabled()
 page.locator('td[data-row="1"][data-col="0"]').click();page.locator('#editor').fill('25');page.locator('#apply').click();expect(page.locator('td[data-row="1"][data-col="0"]')).to_have_text('25')
 with page.expect_download() as dl:page.locator('#save').click()
 assert 'conflict' in Path(dl.value.path()).read_text();assert not errors,errors
 print('Chromium reconstruction PASS: native PDF geometry import, all three merges, edit, undo/redo, save/reopen, low-confidence OCR insertion, collision recovery and save; no JS errors.')
 b.close()
