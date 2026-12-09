import { BUNDLED_PDF_FAMILIES } from '@/core/pdf-fonts/bundledFontCatalog';
import { useEffect, useState } from 'react';
import { importLocalFont, listLocalFonts, removeLocalFont, getPreferredBundledFont, setPreferredBundledFont, type ImportedFontRecord } from '@/core/pdf-fonts/localFontLibrary';
import { Button } from '@/components/ui/Button';

export function LocalFontSettings() {
  const [fonts,setFonts]=useState<ImportedFontRecord[]>([]);
  const [files,setFiles]=useState<File[]>([]);
  const [permission,setPermission]=useState(false);
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState('');
  const [preferred,setPreferred]=useState('');
  useEffect(()=>{
    let active=true;
    void listLocalFonts().then(value=>{if(active)setFonts(value);},error=>{
      if(active)setStatus(error instanceof Error?error.message:String(error));
    });
    void getPreferredBundledFont().then(value=>{if(active)setPreferred(value??'');});
    return ()=>{active=false;};
  },[]);
  async function add() {
    setBusy(true);
    const messages:string[]=[];
    try {
      for(const file of files) {
        try {
          const font=await importLocalFont(file.name,new Uint8Array(await file.arrayBuffer()),permission);
          messages.push('Imported '+font.family+' '+font.style);
        } catch(error) { messages.push(file.name+': '+(error instanceof Error?error.message:String(error))); }
      }
      setFonts(await listLocalFonts());
      setFiles([]);
      setPermission(false);
    } catch(error) { messages.push(error instanceof Error?error.message:String(error)); }
    finally { setStatus(messages.join(' • ')); setBusy(false); }
  }
  async function remove(font:ImportedFontRecord) {
    try {
      await removeLocalFont(font.id);
      setFonts(await listLocalFonts());
      setStatus('Removed '+font.family+' '+font.style+' from local library. Previously saved PDFs are unchanged.');
    } catch(error) { setStatus(error instanceof Error?error.message:String(error)); }
  }
  async function changePreference(value:string) {
    try { await setPreferredBundledFont(value||undefined); setPreferred(value); }
    catch(error){setStatus(error instanceof Error?error.message:String(error));}
  }
  return <>
    <h2 id="docplane-settings-fonts-heading" className="text-lg font-semibold">PDF fonts</h2>
    <p className="mt-1 text-sm">3 standard families and {BUNDLED_PDF_FAMILIES.length} embeddable families ({BUNDLED_PDF_FAMILIES.reduce((total,f)=>total+f.styles.length,0)} bundled faces). Font files load on demand.</p>
    <label className="mt-3 block text-sm font-medium">Preferred bundled substitute
      <select aria-label="Preferred bundled substitute" className="mt-1 block w-full rounded-md border border-slate-300 bg-white p-2 dark:border-slate-700 dark:bg-slate-900"
        value={preferred} onChange={event=>void changePreference(event.target.value)}>
        <option value="">Automatic — match original family</option>
        {BUNDLED_PDF_FAMILIES.filter(f=>f.nativeRecovery).map(f=><option key={f.id} value={f.id}>{f.label}</option>)}
      </select>
    </label>
    <details className="mt-3 rounded-md border border-slate-200 p-2 dark:border-slate-700">
      <summary className="cursor-pointer font-medium">Bundled font catalog</summary>
      <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">Helvetica, Times and Courier are standard PDF families. The following outline fonts are bundled locally.</p>
      <div className="mt-2 space-y-1">
        {BUNDLED_PDF_FAMILIES.map(f=><div key={f.id} className="flex flex-wrap justify-between gap-x-2 border-b border-slate-100 py-1 text-sm dark:border-slate-800">
          <span>{f.label}</span><span className="text-xs text-slate-500 dark:text-slate-400">{f.styles.join(', ')}{f.nativeRecovery?'':' · shaping integration pending'}</span>
        </div>)}
      </div>
    </details>
    <h3 className="mt-5 font-semibold">Local imported fonts</h3>
    <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
      Import licensed static TTF or OTF faces for native text recovery. Files remain in this browser, not on a server.
      A matching face is used only when its glyph outlines and metrics agree with the original PDF.
    </p>
    <label className="mt-3 block text-sm font-medium">Choose font files
      <input key={files.length===0?'empty':'selected'} type="file" accept=".ttf,.otf,font/ttf,font/otf" multiple
        aria-label="Choose local font files" className="mt-1 block w-full text-sm"
        onChange={event=>setFiles(Array.from(event.target.files??[]))}/>
    </label>
    {files.length>0&&<p className="mt-1 text-xs">{files.map(file=>file.name).join(', ')}</p>}
    <label className="mt-3 flex items-start gap-2 text-sm">
      <input type="checkbox" className="mt-1 accent-blue-600" checked={permission} onChange={event=>setPermission(event.target.checked)}/>
      I have permission to embed these fonts in editable PDFs.
    </label>
    <Button className="mt-3" variant="secondary" disabled={busy||!files.length||!permission} onClick={()=>void add()}>
      {busy?'Importing fonts…':'Import fonts'}
    </Button>
    <p role="status" className="mt-2 break-words text-sm">{status}</p>
    <div className="mt-3 space-y-2" aria-label="Imported fonts">
      {fonts.map(font=><div key={font.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 p-2 dark:border-slate-700">
        <div className="min-w-0">
          <p className="break-words font-medium">{font.family} — {font.style}</p>
          <p className="break-words text-xs text-slate-600 dark:text-slate-300">{font.face} · {font.format} · {Math.ceil(font.bytes.byteLength/1024)} KB</p>
        </div>
        <Button variant="secondary" aria-label={'Remove '+font.face} onClick={()=>void remove(font)}>Remove</Button>
      </div>)}
      {!fonts.length&&<p className="text-sm text-slate-600 dark:text-slate-300">No imported fonts.</p>}
    </div>
  </>;
}
