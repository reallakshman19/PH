from playwright.sync_api import sync_playwright, expect
from pathlib import Path
import json,os,tempfile,subprocess,re
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM','/usr/bin/chromium'),args=['--no-sandbox'])
    page=browser.new_page(accept_downloads=True); errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
    page.set_content((Path(__file__).resolve().parents[1]/'table-pro-offline.html').read_text())
    expect(page.locator('td')).to_have_count(20)
    page.locator('#editor').fill('Pipe mm2')
    page.locator('#editor').evaluate('(e)=>e.setSelectionRange(0,4)')
    page.locator('#richBold').click()
    expect(page.locator('td[data-row="0"][data-col="0"] span').first).to_have_text('Pipe')
    assert page.locator('td[data-row="0"][data-col="0"] span').first.evaluate('(e)=>e.style.fontWeight')=='bold'
    page.locator('#editor').evaluate('(e)=>e.setSelectionRange(7,8)')
    page.locator('#richSuper').click()
    assert page.locator('td[data-row="0"][data-col="0"] span').last.evaluate('(e)=>e.style.verticalAlign')=='super'
    with page.expect_download() as dl:page.locator('#save').click()
    data=Path(dl.value.path()).read_bytes(); saved=json.loads(data)
    assert any(r.get('script')=='super' for c in saved['cells'].values() for r in c.get('runs',[]))
    page.locator('#file').set_input_files({'name':'table.tablepro','mimeType':'application/json','buffer':data})
    assert page.locator('td[data-row="0"][data-col="0"] span').last.evaluate('(e)=>e.style.verticalAlign')=='super'
    # Create a long document through the real CSV import path.
    csv='Line,Description,Pressure\n'+''.join(f'P-{i:03},Long engineering description with insulation and clearance requirements,25\n' for i in range(1,81))
    page.locator('#file').set_input_files({'name':'line-list.csv','mimeType':'text/csv','buffer':csv.encode()})
    expect(page.locator('td')).to_have_count(243)
    page.locator('#headers').fill('1');page.locator('#headers').press('Tab')
    page.locator('#preview').click()
    expect(page.locator('#pages')).to_be_visible()
    count=page.locator('.print-sheet').count();assert count>1,count
    assert page.locator('.print-sheet').nth(1).locator('.page-fragment').count()==2
    assert 'Line' in page.locator('.print-sheet').nth(1).locator('.page-fragment').first.inner_text()
    assert 'P-080' in page.locator('.print-sheet').last.inner_text()
    with tempfile.TemporaryDirectory() as temp:
        pdf=Path(temp)/'print.pdf'
        page.pdf(path=str(pdf),prefer_css_page_size=True,print_background=True)
        details=subprocess.check_output(['pdfinfo',str(pdf)],text=True)
        actual=int(re.search(r'^Pages:\s+(\d+)',details,re.M).group(1));assert actual==count,(actual,count)
        text=subprocess.check_output(['pdftotext','-layout',str(pdf),'-'],text=True)
        for i in range(1,81):assert text.count(f'P-{i:03}')==1,(i,text.count(f'P-{i:03}'))
        print(f'Browser PDF print PASS: {actual} physical PDF pages, all 80 unique line IDs extracted exactly once.')
    page.locator('#layoutMode').select_option('content');assert page.locator('.print-sheet').count()>0
    page.locator('#preview').click();expect(page.locator('td')).to_have_count(243)
    assert not errors,errors
    print(f'Chromium document PASS: range bold and superscript, JSON roundtrip, CSV import, {count} paginated sheets, repeated header, final data row, mode switch, grid return; 0 page errors.')
    browser.close()
