from playwright.sync_api import sync_playwright, expect
from pathlib import Path
import json, os
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM','/usr/bin/chromium'),args=['--no-sandbox'])
    page=browser.new_page(accept_downloads=True)
    errors=[]
    page.on('pageerror',lambda err:errors.append(str(err)))
    inline=os.environ.get('TABLE_PRO_INLINE')=='1'
    if inline:
        page.set_content((Path(__file__).resolve().parents[1]/'table-pro-offline.html').read_text())
    else:
        page.goto(os.environ.get('TABLE_PRO_URL','http://127.0.0.1:8765/web/'))
    expect(page.locator('td')).to_have_count(20)
    page.locator('#editor').fill('Line No.')
    page.locator('td[data-row="0"][data-col="1"]').click()
    expect(page.locator('#address')).to_have_text('B1')
    expect(page.locator('td[data-row="0"][data-col="0"]')).to_have_text('Line No.')
    page.locator('#editor').fill('Size')
    page.locator('#apply').click()
    page.locator('td[data-row="0"][data-col="0"]').click(modifiers=['Shift'])
    page.locator('#merge').click()
    expect(page.locator('td[data-row="0"][data-col="0"]')).to_have_attribute('colspan','2')
    expect(page.locator('td')).to_have_count(19)
    page.locator('#undo').click()
    expect(page.locator('td')).to_have_count(20)
    page.locator('#redo').click()
    expect(page.locator('td')).to_have_count(19)
    page.locator('#split').click()
    expect(page.locator('td')).to_have_count(20)
    page.locator('#addrow').click()
    expect(page.locator('td')).to_have_count(24)
    page.locator('#addcol').click()
    expect(page.locator('td')).to_have_count(30)
    with page.expect_download() as dl: page.locator('#save').click()
    saved=Path(dl.value.path())
    data=json.loads(saved.read_text())
    assert len(data['rows'])==6 and len(data['columns'])==5
    if not inline:
        page.reload()
        expect(page.locator('td')).to_have_count(30)
    page.locator('#file').set_input_files({'name':'table.tablepro','mimeType':'application/json','buffer':saved.read_bytes()})
    expect(page.locator('td')).to_have_count(30)
    with page.expect_download() as dl: page.locator('#csv').click()
    assert 'Line No.' in Path(dl.value.path()).read_text()
    assert not errors,errors
    print('Chromium smoke PASS: text edit, selection, merge, undo, redo, split, insert row/column, JSON download, reopen, CSV export; no page errors. Reload recovery tested only in navigated mode.')
    browser.close()
