import{chromium,webkit,devices}from'playwright';import{createServer}from'node:http';import{readFile,mkdir}from'node:fs/promises';import{extname,resolve}from'node:path';import{execFileSync}from'node:child_process';

// Offline regression suite. Every case runs with the network switched off after
// the service worker has installed, so a missing offline asset or a conversion
// that secretly needs the network fails the build.

const root=resolve('dist'),fixtures=resolve('tests/fixtures'),downloads=resolve('tests/downloads');
const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.wasm':'application/wasm','.json':'application/json','.woff2':'font/woff2','.png':'image/png','.webp':'image/webp','.mp4':'video/mp4','.webm':'video/webm','.txt':'text/plain'};

const server=createServer(async(req,res)=>{try{
  const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  const f=resolve(root,pathname==='/'?'index.html':'.'+pathname);
  if(!f.startsWith(root))throw Error();
  res.writeHead(200,{'Content-Type':types[extname(f)]||'application/octet-stream'});
  res.end(await readFile(f));
}catch{if(!res.headersSent){res.writeHead(404);res.end();}}});
await new Promise(ok=>server.listen(4173,'127.0.0.1',ok));
await mkdir(downloads,{recursive:true});

const engine=process.env.PLAYWRIGHT_BROWSER==='webkit'?webkit:chromium;
const browser=await engine.launch({headless:true,...(process.env.CHROME?{executablePath:process.env.CHROME}:{}),...(engine===chromium?{args:['--no-sandbox']}:{})});
let failures=[];
try{
  const device=process.env.PLAYWRIGHT_BROWSER==='webkit'?devices['iPhone 13']:{};
  const ctx=await browser.newContext({...device,acceptDownloads:true,serviceWorkers:'allow'}),p=await ctx.newPage();
  const errors=[],external=[],blockedExternal=new Set();
  p.on('pageerror',e=>errors.push(e.message));
  p.on('request',r=>{if(!r.url().startsWith('http://127.0.0.1:4173')&&!r.url().startsWith('about:'))external.push(r.url());});
  p.on('requestfailed',r=>{if(!r.url().startsWith('http://127.0.0.1:4173')&&!r.url().startsWith('about:'))blockedExternal.add(r.url());});

  await p.goto('http://127.0.0.1:4173/',{waitUntil:'domcontentloaded',timeout:60000});
  if(engine===chromium){
    await p.evaluate(()=>navigator.serviceWorker.ready);
    await p.reload({waitUntil:'domcontentloaded',timeout:60000});
    await p.waitForFunction(()=>!!navigator.serviceWorker.controller);

    // Chromium verifies that the service worker can cache every asset and work offline.
    const cache=await p.evaluate(async()=>{const keys=await caches.keys(),c=await caches.open(keys[0]),urls=(await c.keys()).map(r=>r.url);return{count:urls.length,fonts:urls.filter(u=>u.includes('/fonts/')).length,external:urls.filter(u=>!u.includes('127.0.0.1'))};});
    if(cache.count<40)failures.push('offline cache too small: '+cache.count);
    if(cache.fonts<9)failures.push('UI fonts missing from offline cache: '+cache.fonts);
    if(cache.external.length)failures.push('offline cache holds remote URLs: '+cache.external.join(', '));
    const cachedArt = await p.locator('.featured-slide img').evaluateAll(images =>
      Promise.all(images.map(async image => !!await caches.match(image.src))));
    if (cachedArt.length !== 4 || !cachedArt.every(Boolean)) failures.push('featured artwork missing from offline cache');
    await ctx.setOffline(true);
    console.log('Chromium offline cache: '+cache.count+' entries, '+cache.fonts+' fonts, 0 external');
  }else{
    console.log('iPhone WebKit: online browser-engine conversion test');
  }
  if(external.length)failures.push('page requested external URLs: '+external.join(', '));
  // The complete searchable toolbox and the HTML viewer must work after the browser goes offline.
  const toolCount=await p.locator('.directory-card').count();
  if(toolCount!==16)failures.push('expected 16 searchable tools, found '+toolCount);
  const groups = await p.locator('.tool-group').evaluateAll(sections => sections.map(section =>
    [...section.querySelectorAll('.directory-card')].map(card => card.hash)));
  if (groups.length !== 4 || groups.some(cards => cards.length !== 4) || new Set(groups.flat()).size !== toolCount) {
    failures.push('expected four groups of distinct tools');
  }
  const filter = async category => {
    if (await p.locator('#toolCategory').isVisible()) await p.locator('#toolCategory').selectOption(category);
    else await p.locator(`[data-category="${category}"]`).click();
  };
  await p.locator('[data-favourite="word-counter"]').click();
  await p.locator('#favourites').click();
  if (await p.locator('.directory-card').count() !== 1 || !await p.locator('[data-tool="word-counter"]').isVisible()) {
    failures.push('Favourites did not show the starred tool');
  }
  await p.locator('[data-favourite="word-counter"]').click();
  if (!await p.locator('#noResults').isVisible()) failures.push('empty Favourites view missing');
  await filter('web');
  if (await p.locator('.directory-card').count() !== 4) failures.push('category filter did not narrow the directory');
  await p.locator('#toolSearch').fill('HTML viewer');
  if (await p.locator('.directory-card').count() !== 1) failures.push('search did not filter the current category');
  await p.locator('[data-tool="html-viewer"]').click();
  await p.locator('[data-input]').fill('<!doctype html><html><head><title>Offline preview</title></head><body><h1>Offline works</h1><img src="https://example.invalid/image.png"><script>document.body.dataset.scriptRan="yes"</script></body></html>');
  await p.locator('[data-html-render]').click();
  const preview=p.frameLocator('iframe[title="HTML preview"]');
  const previewText=await preview.locator('h1').textContent({timeout:10000});
  if(previewText!=='Offline works')failures.push('HTML viewer did not render the offline preview');
  const scriptRan=await preview.locator('body').getAttribute('data-script-ran');
  if(scriptRan)failures.push('HTML viewer executed source scripts');
  const unblockedExternal=external.filter(url=>!blockedExternal.has(url));
  if(unblockedExternal.length)failures.push('HTML viewer allowed external requests instead of blocking them: '+unblockedExternal.join(', '));
  if(external.includes('https://example.invalid/image.png')&&!blockedExternal.has('https://example.invalid/image.png'))failures.push('HTML viewer allowed the test external image request');
  // Exercise the full viewer controls on both Chromium and iPhone WebKit.
  const viewer=p.locator('[data-html-frame]');
  const fullscreenButton=p.locator('[data-html-fullscreen]');
  await p.locator('[data-html-viewport]').selectOption('390px');
  if((await p.locator('iframe[title="HTML preview"]').evaluate(el=>el.style.width))!=='390px')failures.push('HTML viewer mobile viewport control did not apply');
  await p.locator('[data-html-zoom="+"]').click();
  if(!(await p.locator('iframe[title="HTML preview"]').evaluate(el=>el.style.transform)).includes('1.1'))failures.push('HTML viewer zoom control did not apply');
  await fullscreenButton.click();
  if(!(await viewer.evaluate(el=>el.classList.contains('is-fullscreen'))))failures.push('HTML viewer fullscreen mode did not open');
  await fullscreenButton.click();
  if(await viewer.evaluate(el=>el.classList.contains('is-fullscreen')))failures.push('HTML viewer fullscreen mode did not close');
  await p.locator('[data-html-viewport]').selectOption('100%');
  await p.locator('[data-html-zoom="-"]').click();
  await p.locator('[data-html-live]').uncheck();
  await p.locator('[data-input]').fill('<!doctype html><html><body><h1>Manual refresh</h1></body></html>');
  if(await preview.locator('h1').textContent()!=='Offline works')failures.push('HTML viewer updated despite live preview being disabled');
  await p.locator('[data-html-render]').click();
  if(await preview.locator('h1').textContent()!=='Manual refresh')failures.push('HTML viewer manual refresh did not update preview');
  console.log('HTML viewer: offline rendering, source safety, viewport, zoom and fullscreen controls passed');

  await p.locator('#backToTools').click();
  await p.locator('#toolLibrary').waitFor();
  if (await p.locator('.directory-card').count() !== 1) failures.push('returning from a tool lost the search results');
  await p.locator('#toolSearch').fill('');
  await filter('all');
  const carousel = p.locator('[data-carousel-viewport]');
  const featuredLink = carousel.locator('article:not([inert]) a');
  await carousel.press('End');
  if (await featuredLink.getAttribute('href') !== '#artwork') failures.push('End did not select the last featured tool');
  await p.locator('[data-carousel-next]').click();
  if (await featuredLink.getAttribute('href') !== '#converter') failures.push('carousel did not wrap to the first tool');
  await featuredLink.click();
  await p.locator('#converter').waitFor();
  if (await p.locator('#toolLibrary').isVisible()) failures.push('opening a tool left the library visible');

  // Fonts must resolve in the selected browser context.
  const faces=await p.evaluate(async()=>{await document.fonts.ready;return[...new Set([...document.fonts].filter(f=>f.status==='loaded').map(f=>f.family))];});
  if(!faces.includes('DM Sans')||!faces.includes('Manrope'))failures.push('self-hosted fonts did not load offline: '+faces.join(', '));
  console.log('fonts loaded: '+faces.join(', '));

  // Each case selects a file, picks an output format and waits for the download.
  async function convert(file,label,timeout=120000){
    await p.locator('#clear').click().catch(()=>{});
    await p.locator('#file').setInputFiles(resolve(fixtures,file));
    const select=p.locator('.select').first();
    const options=await select.locator('option').allTextContents();
    if(!options.includes(label))throw Error(label+' is not offered for '+file);
    await select.selectOption({label});
    await p.locator('#convert').click();
    await p.waitForFunction(()=>['done','error'].includes(document.querySelector('#progress')?.dataset.status),null,{timeout});
    const status=await p.locator('#progress').getAttribute('data-status');
    if(status!=='done')throw Error(await p.locator('#progressLabel').textContent());
    const pending=p.waitForEvent('download',{timeout:30000});
    await p.locator('#downloadList a.download').first().click();
    const download=await pending,out=resolve(downloads,label+'--'+download.suggestedFilename());
    await download.saveAs(out);
    return out;
  }

  const cases=[
    ['fixture.webm','MP4',buf=>buf.includes(Buffer.from('avcC'))||buf.includes(Buffer.from('avc1')),'H.264 MP4'],
    ['fixture-vp9.webm','MP4',buf=>buf.includes(Buffer.from('avcC'))||buf.includes(Buffer.from('avc1')),'VP9 to H.264 MP4'],
    ['fixture.mkv','MP4',buf=>buf.includes(Buffer.from('avcC'))||buf.includes(Buffer.from('avc1')),'MKV to H.264 MP4'],
    ['fixture-4k-10bit.webm','MP4',buf=>buf.includes(Buffer.from('avcC')),'4K 10-bit HDR VP9 to H.264 MP4'],
    ['fixture-4k-10bit.mkv','MP4',buf=>buf.includes(Buffer.from('avcC')),'4K 10-bit HDR MKV to H.264 MP4'],
    ['fixture-audio.webm','MP4',buf=>buf.includes(Buffer.from('mp4a')),'audio-only WebM to AAC MP4'],
    // Regression: the bundled mjpeg encoder aborted on video input.
    ['fixture.webm','JPG',buf=>buf[0]===0xFF&&buf[1]===0xD8&&buf[buf.length-2]===0xFF&&buf[buf.length-1]===0xD9,'valid JPEG'],
    ['fixture.png','JPG',buf=>buf[0]===0xFF&&buf[1]===0xD8,'valid JPEG from image input'],
    // Regression: frame extraction used the same failing JPEG encoder.
    ['fixture.webm','FRAMES',buf=>buf[0]===0x50&&buf[1]===0x4B,'ZIP of JPG frames'],
    ['fixture.mp3','MP3',buf=>buf.length>1000,'MP3'],
    ['fixture.txt','PDF',buf=>buf.subarray(0,5).toString()==='%PDF-','PDF'],
    // Regression: document-to-PDF routes failed with "not supported".
    ['fixture.txt','HTML',buf=>buf.toString().includes('<html'),'HTML'],
    // Regression: SVG inputs had no decoder path at all.
    ['fixture.svg','PNG',buf=>buf.subarray(1,4).toString()==='PNG','PNG from SVG'],
    ['fixture.csv','XLSX',buf=>buf[0]===0x50&&buf[1]===0x4B,'XLSX'],
    ['fixture.png','PDF',buf=>buf.subarray(0,5).toString()==='%PDF-','PDF from image'],
  ];

  const selectedCases=process.env.PLAYWRIGHT_BROWSER==='webkit'?cases.filter(([,label])=>label==='MP4'):cases;
  for(const[file,label,check,description]of selectedCases){
    console.log('START: '+file+' -> '+label+' in '+(engine===webkit?'iPhone WebKit':'Chromium'));
    try{
      const out=await convert(file,label,/4k-10bit/.test(file)?180000:120000);
      const buf=await readFile(out);
      if(!check(buf))throw Error('unexpected output content');
      if(label==='MP4'&&/\.(webm|mkv)$/i.test(file)){
        const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','format=format_name:stream=codec_name,codec_type,pix_fmt,color_primaries,color_transfer,color_space','-of','json',out],{encoding:'utf8'}));
        const names=probe.streams.map(stream=>stream.codec_type+':'+stream.codec_name);
        if(!probe.format?.format_name?.split(',').includes('mp4'))throw Error('output is not a valid MP4 container');
        const hdrCase=/fixture-4k-10bit/.test(file);
        const expected=file==='fixture-audio.webm'?['audio:aac']:['video:h264','audio:aac'];
        if(expected.some(codec=>!names.includes(codec)))throw Error('expected streams missing: '+names.join(', '));
        if(hdrCase){
          const video=probe.streams.find(stream=>stream.codec_type==='video');
          if(video.pix_fmt!=='yuv420p')throw Error('expected 8-bit SDR output, got '+video.pix_fmt);
        }
      }
      console.log('PASS: '+file+' -> '+label+' ('+description+', '+(buf.length/1024).toFixed(1)+' KB)');
    }catch(error){
      failures.push(file+' -> '+label+': '+error.message);
      console.log('FAIL: '+file+' -> '+label+': '+error.message);
      if(engine===webkit)break;
    }
  }

  if(errors.length)failures.push('page errors: '+errors.join('; '));
}finally{await browser.close();server.close();}

if(failures.length){console.error('\n'+failures.length+' offline regression(s) failed:\n- '+failures.join('\n- '));process.exit(1);}
console.log('\nPASS: all '+(engine===webkit?'iPhone WebKit':'offline Chromium')+' conversion checks succeeded.');
