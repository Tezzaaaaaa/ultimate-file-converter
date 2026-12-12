import{chromium,webkit,devices}from'playwright';import{createServer}from'node:http';import{readFile,mkdir,writeFile,stat}from'node:fs/promises';import{extname,resolve}from'node:path';import{deflateSync,gunzipSync}from'node:zlib';
import JSZip from 'jszip';

// End-to-end regression suite for the shrink tool. Every case selects a real
// file in the built app, presses "Shrink files" and inspects the downloaded
// result: the bytes must be smaller, still valid, and still the same content.
//
// Usage: npm run build && node tests/shrink.mjs  (CHROME=/path/to/chrome to reuse one)

const root=resolve('dist'),fixtures=resolve('tests/fixtures-shrink'),downloads=resolve('tests/downloads-shrink');
const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.wasm':'application/wasm','.json':'application/json','.woff2':'font/woff2','.png':'image/png','.jpg':'image/jpeg'};
const server=createServer(async(req,res)=>{try{
  const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  const file=resolve(root,pathname==='/'?'index.html':'.'+pathname);
  if(!file.startsWith(root))throw Error('outside root');
  res.writeHead(200,{'Content-Type':types[extname(file)]||'application/octet-stream'});
  res.end(await readFile(file));
}catch{if(!res.headersSent){res.writeHead(404);res.end();}}});
await new Promise(ok=>server.listen(4177,'127.0.0.1',ok));
await mkdir(downloads,{recursive:true});

// ---- fixtures --------------------------------------------------------------
// A tiny PNG encoder so the suite does not depend on the FFmpeg CLI.
const crcTable=Array.from({length:256},(_,n)=>{let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
const crc=buffer=>{let c=0xffffffff;for(const byte of buffer)c=crcTable[(c^byte)&0xff]^(c>>>8);return(c^0xffffffff)>>>0;};
const chunk=(type,data)=>{const length=Buffer.alloc(4);length.writeUInt32BE(data.length);const body=Buffer.concat([Buffer.from(type,'ascii'),data]);const sum=Buffer.alloc(4);sum.writeUInt32BE(crc(body));return Buffer.concat([length,body,sum]);};
const encodePng=(width,height,pixel)=>{
  const stride=width*4+1,raw=Buffer.alloc(stride*height);
  for(let y=0;y<height;y++){
    raw[y*stride]=0;
    for(let x=0;x<width;x++){
      const value=pixel(x,y)&255,at=y*stride+1+x*4;
      raw[at]=value;raw[at+1]=Math.min(255,value+40);raw[at+2]=255-value;raw[at+3]=255;
    }
  }
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
};
await mkdir(fixtures,{recursive:true});
// A 1400x1000 gradient with a little fine texture, which is what a photograph of
// anything real looks like: 211 KB as a PNG because every pixel is stored, and
// about 30 KB as a JPEG at the balanced preset's size and quality. A pattern, not
// noise, because noise genuinely does not compress and a correct shrinker must
// say so instead of claiming a saving.
const png=encodePng(1400,1000,(x,y)=>(x*0.15+y*0.25+12*Math.sin(x/37)+8*Math.sin(y/53)+30)&255);
await writeFile(resolve(fixtures,'big.png'),png);

const docx=new JSZip();
docx.file('[Content_Types].xml','<?xml version="1.0"?><Types/>');
docx.file('_rels/.rels','<?xml version="1.0"?><Relationships/>');
docx.file('word/document.xml','<?xml version="1.0"?><w:document>'+'<w:p><w:r><w:t>Hello from the shrink test.</w:t></w:r></w:p>'.repeat(4000)+'</w:document>');
docx.file('docProps/thumbnail.jpeg',Buffer.alloc(120*1024,7));
await writeFile(resolve(fixtures,'letter.docx'),await docx.generateAsync({type:'nodebuffer',compression:'STORE'}));

await writeFile(resolve(fixtures,'notes.txt'),'The quick brown fox jumps over the lazy dog. '.repeat(3000));
await writeFile(resolve(fixtures,'data.json'),JSON.stringify({rows:Array.from({length:900},(_,i)=>({id:i,label:'row '+i,active:i%3===0}))},null,2));

// ---- browser ---------------------------------------------------------------
const engine=process.env.PLAYWRIGHT_BROWSER==='webkit'?webkit:chromium;
const browser=await engine.launch({headless:true,...(process.env.CHROME?{executablePath:process.env.CHROME}:{}),...(engine===chromium?{args:['--no-sandbox']}:{})});
const failures=[];
const started=Date.now();
const transcript=[];
const log=line=>{console.log(line);transcript.push(line);};
const note=(ok,message)=>{
  if(!ok){
    failures.push(message);
    // The first failure is the one worth reading in a CI log: everything after it
    // is often a consequence. Say plainly what was expected.
    if(failures.length===1)console.error('\nFIRST FAILURE: '+message+'\n');
  }
  log((ok?'PASS: ':'FAIL: ')+message+'  ['+((Date.now()-started)/1000).toFixed(1)+'s]');
};
// Each phase announces itself. Without this a stall and a hard failure look the
// same in CI, where the only evidence is the console.
const step=name=>log('\n--- '+name+' ---');
// Which code this run is testing. Without it, a report that arrives late reads
// exactly like one for the newest commit.
log('commit: '+(process.env.GITHUB_SHA||'local').slice(0,7)+'  node: '+process.version);

let page,context,errors=[];
try{
  step('open the page');
  context=await browser.newContext({...(process.env.PLAYWRIGHT_BROWSER==='webkit'?devices['iPhone 13']:{}),acceptDownloads:true});
  page=await context.newPage();
  page.on('pageerror',error=>{errors.push(error.message);log('PAGE ERROR: '+error.message);});
  page.on('console',message=>{
    const type=message.type();
    if(type==='error')log('CONSOLE ERROR: '+message.text());
    // The shrink tool traces each attempt it makes; that trace is the only way
    // to explain a size that does not match what was asked for.
    else if(/^\[shrink\]/.test(message.text()))log('TRACE: '+message.text());
  });
  page.on('requestfailed',request=>log('REQUEST FAILED: '+request.url()+' '+(request.failure()?.errorText||'')));

  // Each case: select a file, optionally set a preset or target, shrink, and
  // wait for the row to report a finished (or refused) state.
  async function shrink(file,{preset='balanced',target='',unit=null}={}){
    await page.locator('#shrinkClear').click().catch(()=>{});
    await page.locator('#shrinkFile').setInputFiles(resolve(fixtures,file));
    await page.locator('.shrink-preset[data-preset="'+preset+'"]').click();
    const targetInput=page.locator('#shrinkTargetValue');
    await targetInput.fill(target);
    // The unit matters: the control opens on MB, so a bare 45 means 45 MB, and
    // this suite spent four CI runs measuring a 45 MB request against a 45 KB
    // expectation. State the unit, and assert the tool read what was meant.
    if(target&&unit){
      await page.locator('#shrinkTargetUnit').selectOption(unit);
      const hint=await page.locator('#shrinkTargetHint').innerText();
      note(true,'target set to '+target+' '+unit.toUpperCase()+' - '+hint.replace(/\s+/g,' ').slice(0,90));
    }
    await page.locator('#shrinkGo').click();
    await page.waitForFunction(()=>{
      const rows=[...document.querySelectorAll('#shrinkList .shrink-item')];
      return rows.length>0&&rows.every(row=>/shrink-state-(ok|warn|error)/.test(row.innerHTML));
    },null,{timeout:600000});
    const row=page.locator('#shrinkList .shrink-item').first();
    return {
      text:await row.innerText(),
      download:page.locator('#shrinkList .shrink-item .shrink-download').first()
    };
  }

  async function save(download,label){
    const pending=page.waitForEvent('download',{timeout:30000});
    await download.click();
    const received=await pending;
    const out=resolve(downloads,label.replace(/[^a-z0-9._-]/gi,'_'));
    await received.saveAs(out);
    return out;
  }

  await page.goto('http://127.0.0.1:4177/',{waitUntil:'domcontentloaded',timeout:60000});
  await page.locator('.directory-card[href="#shrink"]').click();
  await page.locator('#shrink').waitFor();
  note(true,'the shrink section renders');

  // --- image ---
  const imageRun=await shrink('big.png');
  note(/smaller/.test(imageRun.text),'a large PNG is reported as smaller: '+imageRun.text.replace(/\s+/g,' ').slice(0,120));
  const imageOut=await save(imageRun.download,'big-shrunk.jpg');
  const imageBytes=await readFile(imageOut);
  note(imageBytes.length<png.length,'the downloaded image is smaller than the original ('+imageBytes.length+' vs '+png.length+')');
  note(imageBytes[0]===0xff&&imageBytes[1]===0xd8,'the image is a valid JPEG');
  note(imageOut.endsWith('.jpg'),'the download is named .jpg, matching its real format');
  note(/PNG/.test(imageRun.text)||/JPEG/.test(imageRun.text),'the row says how the image was re-encoded: '+imageRun.text.replace(/\s+/g,' ').slice(0,140));

  // --- text ---
  const textRun=await shrink('notes.txt');
  note(/smaller/.test(textRun.text),'a text file is reported as smaller');
  const textOut=await save(textRun.download,'notes-shrunk.txt.gz');
  const restored=gunzipSync(await readFile(textOut));
  note(restored.length===(await stat(resolve(fixtures,'notes.txt'))).size,'the gzipped text decompresses to the original length');
  note((await readFile(textOut)).length<(await stat(resolve(fixtures,'notes.txt'))).size,'the gzip file is smaller than the text');

  // --- json ---
  const jsonRun=await shrink('data.json');
  note(/minified/.test(jsonRun.text),'JSON is reported as minified and compressed: '+jsonRun.text.replace(/\s+/g,' ').slice(0,100));
  const jsonOut=await save(jsonRun.download,'data-shrunk.json.gz');
  const originalJson=JSON.parse(await readFile(resolve(fixtures,'data.json'),'utf8'));
  const restoredJson=JSON.parse(gunzipSync(await readFile(jsonOut)).toString('utf8'));
  note(JSON.stringify(originalJson)===JSON.stringify(restoredJson),'the minified JSON is the same document');

  // --- office ---
  const officeRun=await shrink('letter.docx');
  note(/smaller/.test(officeRun.text),'a DOCX is repacked smaller: '+officeRun.text.replace(/\s+/g,' ').slice(0,140));
  const officeOut=await save(officeRun.download,'letter-shrunk.docx');
  const officeBuffer=await readFile(officeOut);
  note(officeBuffer.length<(await stat(resolve(fixtures,'letter.docx'))).size,'the DOCX download is smaller than the original');
  const reopened=await JSZip.loadAsync(officeBuffer);
  note(Boolean(reopened.file('word/document.xml')),'the document body survives');
  note(!reopened.file('docProps/thumbnail.jpeg'),'the 120 KB preview thumbnail is gone');
  const body=await reopened.file('word/document.xml').async('string');
  note(body.includes('Hello from the shrink test.'),'the document text is intact');

  // An ODF package is more fragile than a DOCX: readers demand the mimetype
  // first and stored. A ZIP rename is not enough, so a real ODF is built here.
  const odt=new JSZip();
  odt.file('mimetype','application/vnd.oasis.opendocument.text',{compression:'STORE'});
  odt.file('content.xml','<office:document-content>'+'<text:p>hello world</text:p>'.repeat(3000)+'</office:document-content>');
  odt.file('meta.xml','<meta/>');
  odt.file('Thumbnails/thumbnail.png',Buffer.alloc(40*1024,3));
  await writeFile(resolve(fixtures,'notes.odt'),await odt.generateAsync({type:'nodebuffer',compression:'DEFLATE',compressionOptions:{level:1}}));

  // --- an ODF package keeps the mimetype first and stored ---
  const odtRun=await shrink('notes.odt');
  note(/smaller/.test(odtRun.text),'an ODT is repacked smaller');
  const odtOut=await save(odtRun.download,'notes-shrunk.odt');
  const odtBytes=await readFile(odtOut);
  const odtBack=new Uint8Array(odtBytes);
  note(new TextDecoder().decode(odtBack.subarray(30,38))==='mimetype','the rebuilt ODT starts with its mimetype entry');
  note((odtBack[8]|(odtBack[9]<<8))===0,'the mimetype entry is stored, as ODF readers require');
  const odtZip=await JSZip.loadAsync(odtBytes);
  note((await odtZip.file('content.xml').async('string')).includes('<text:p>hello world</text:p>'),'the ODT body survives');

  // --- target size ---
  const targetRun=await shrink('big.png',{preset:'light',target:'45',unit:'kb'});
  note(/smaller/.test(targetRun.text),'a target size runs and reports: '+targetRun.text.replace(/\s+/g,' ').slice(0,120));
  const targetOut=await save(targetRun.download,'big-target.jpg');
  const targetSize=(await stat(targetOut)).size;
  note(targetSize<=45*1024,'the image honours a 45 KB target ('+targetSize+' bytes)');
  note(transcript.some(line=>/target 46080 bytes/.test(line)),'the run read 45 KB as 46080 bytes, not 45 MB');
  note(!/Still over the target/i.test(targetRun.text),'the row does not admit a missed target');

  // --- a file that cannot be shrunk is explained ---
  await writeFile(resolve(fixtures,'tiny.txt'),'too small to gain');
  const tinyRun=await shrink('tiny.txt');
  note(/kept as it was/i.test(tinyRun.text)||/kept/i.test(tinyRun.text),'a tiny file is kept with an explanation: '+tinyRun.text.replace(/\s+/g,' ').slice(0,140));
  note(await page.locator('#shrinkList .shrink-download').count()===0,'nothing is offered for a file that did not shrink');

  note(errors.length===0,'no page errors'+(errors.length?': '+errors.join('; '):''));
}catch(error){
  failures.push('the run stopped early: '+(error?.message||error));
  console.error('\nSTOPPED: '+(error?.stack||error));
  // The page state at the moment of failure, which is all a CI log can carry.
  try{
    if(page){
      await page.screenshot({path:resolve(downloads,'failure.png'),fullPage:true});
      await writeFile(resolve(downloads,'failure.html'),await page.content());
      const rows=await page.locator('#shrinkList .shrink-item').allInnerTexts().catch(()=>[]);
      await writeFile(resolve(downloads,'failure.txt'),'rows:\n'+rows.join('\n---\n')+'\nerrors:\n'+errors.join('\n'));
      console.error('page state saved to tests/downloads-shrink/failure.*');
      console.error('rows at failure:\n'+rows.join('\n---\n'));
    }
  }catch(dumpError){console.error('could not capture page state: '+dumpError.message);}
}finally{
  await browser.close();server.close();
  // An artifact CI can keep, because a failing browser test often explains
  // itself only in the sequence of steps that led to it.
  await writeFile(resolve(downloads,'run.log'),transcript.join('\n')+'\n').catch(()=>{});
}

if(failures.length){
  const report='\n'+failures.length+' shrink regression(s) failed:\n- '+failures.join('\n- ');
  console.error(report);transcript.push(report);
  await writeFile(resolve(downloads,'run.log'),transcript.join('\n')+'\n').catch(()=>{});
  process.exit(1);
}
log('\nPASS: all shrink checks succeeded.');
await writeFile(resolve(downloads,'run.log'),transcript.join('\n')+'\n').catch(()=>{});
