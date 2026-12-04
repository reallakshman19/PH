import {readFileSync,writeFileSync} from 'node:fs';
// Package only our own compiler-emitted, statically ordered modules. No third-party loader.
const modules=['content','core','history','formats','layout','document-layout','deskew','reconstruction','html-format','storage','zip-format','office-format','writer-adapter','browser'];
const source=modules.map(name=>readFileSync(`dist/${name}.js`,'utf8').replace(/^import .*;\r?\n/gm,'').replace(/^export (?=(function|class|const|let|var)\b)/gm,'')).join('\n');
const html=readFileSync('web/index.html','utf8').replace('<script type="module" src="../dist/browser.js"></script>',()=>`<script type="module">\n${source.replace(/<\/script/gi,'<\\/script')}\n</script>`);
writeFileSync('table-pro-offline.html',html);
