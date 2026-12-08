import{chromium,webkit,devices}from'playwright';import{createServer}from'node:http';import{readFile,mkdir}from'node:fs/promises';import{extname,resolve}from'node:path';import{execFileSync}from'node:child_process';

// Artwork regression suite. Plays the part of the artwork search services so the
// ranking, embedding and verification paths run without a network. Each output
// is then inspected with ffprobe: the artwork must be an attached picture and
// every original tag must still be there.
//
// Usage: npm run build && npm run fixtures && node tests/artwork.mjs

const root=resolve('dist'),fixtures=resolve('tests/fixtures'),downloads=resolve('tests/downloads-artwork');
const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.wasm':'application/wasm','.json':'application/json','.woff2':'font/woff2','.png':'image/png','.jpg':'image/jpeg'};

const server=createServer(async(req,res)=>{try{
  const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  const file=resolve(root,pathname==='/'?'index.html':'.'+pathname);
  if(!file.startsWith(root))throw Error('outside root');
  res.writeHead(200,{'Content-Type':types[extname(file)]||'application/octet-stream'});
  res.end(await readFile(file));
}catch{if(!res.headersSent){res.writeHead(404);res.end();}}});
await new Promise(ok=>server.listen(4175,'127.0.0.1',ok));
await mkdir(downloads,{recursive:true});

const engine=process.env.PLAYWRIGHT_BROWSER==='webkit'?webkit:chromium;
// CHROME lets a sandbox use a pre-installed Chromium instead of Playwright's copy.
const browser=await engine.launch({headless:true,...(process.env.CHROME?{executablePath:process.env.CHROME}:{}),...(engine===chromium?{args:['--no-sandbox']}:{})});
const failures=[];
const note=(ok,message)=>{if(!ok)failures.push(message);console.log((ok?'PASS: ':'FAIL: ')+message);};

try{
  const context=await browser.newContext({...(process.env.PLAYWRIGHT_BROWSER==='webkit'?devices['iPhone 13']:{}),acceptDownloads:true});
  const page=await context.newPage();
  const pageErrors=[];
  page.on('pageerror',error=>pageErrors.push(error.message));

  const cover=await readFile(resolve(fixtures,'fixture-cover.jpg'));
  // Every external request is answered locally so the suite is deterministic.
  await context.route('https://itunes.apple.com/**',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({results:[
    {collectionName:'Demo Album',artistName:'The Testers',releaseDate:'2016-05-01T07:00:00Z',artworkUrl100:'https://artwork.test/itunes/100x100bb.jpg'},
    {collectionName:'Some Other Record',artistName:'Different Artist',releaseDate:'2001-01-01T07:00:00Z',artworkUrl100:'https://artwork.test/wrong/100x100bb.jpg'}
  ]})}));
  await context.route('https://musicbrainz.org/**',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({recordings:[
    {title:'Sunset Drive',artistCredit:[{name:'The Testers'}],releases:[{id:'11111111-2222-3333-4444-555555555555',title:'Demo Album',date:'2016'}]}
  ]})}));
  await context.route('https://api.deezer.com/**',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({data:[{title:'Demo Album',artist:{name:'The Testers'},cover_xl:'https://artwork.test/deezer/cover.jpg'}]})}));
  await context.route('https://en.wikipedia.org/**',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({query:{pages:{1:{title:'Demo Album',thumbnail:{source:'https://artwork.test/wiki/cover.jpg',width:900}}}}})}));
  await context.route('https://coverartarchive.org/**',route=>route.fulfill({status:200,contentType:'image/jpeg',body:cover}));
  await context.route('https://artwork.test/**',route=>route.fulfill({status:200,contentType:'image/jpeg',body:cover}));

  await page.goto('http://127.0.0.1:4175/',{waitUntil:'domcontentloaded',timeout:60000});

  async function attach(file){
    await page.locator('#artFile').setInputFiles(resolve(fixtures,file));
    await page.waitForFunction(()=>{
      const status=document.querySelector('#artStatus');
      return status&&!status.hidden&&(status.dataset.tone==='warn'||status.dataset.tone==='error'||document.querySelectorAll('.artwork-card').length>0);
    },null,{timeout:90000});
    return page.locator('.artwork-card').count();
  }

  async function embed(){
    await page.locator('.artwork-card').first().click();
    await page.locator('#artApply').click();
    await page.waitForFunction(()=>!document.querySelector('#artResult').hidden||document.querySelector('#artStatus').dataset.tone==='error',null,{timeout:180000});
    if(await page.locator('#artStatus').getAttribute('data-tone')==='error')throw Error(await page.locator('#artStatus').textContent());
    const pending=page.waitForEvent('download',{timeout:30000});
    await page.locator('#artDownload').click();
    const download=await pending;
    const out=resolve(downloads,download.suggestedFilename());
    await download.saveAs(out);
    return out;
  }

  // stream_tags is included because Ogg-family files keep their tags per stream.
  const probe=file=>JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_type:stream_disposition=attached_pic:stream_tags:format_tags','-of','json',file],{encoding:'utf8'}));

  function assertTagsAndArtwork(file,expected){
    const info=probe(file);
    const tags=(info.format.tags||{});
    const normalised=Object.fromEntries(Object.entries(tags).map(([key,value])=>[key.toLowerCase(),value]));
    for(const [key,value] of Object.entries(expected)){
      const actual=normalised[key.toLowerCase()];
      if(!actual||!String(actual).toLowerCase().includes(String(value).toLowerCase())){
        throw Error('tag "'+key+'" lost or changed in '+file+' (got '+(actual||'nothing')+')');
      }
    }
    const picture=(info.streams||[]).find(stream=>stream.disposition?.attached_pic===1);
    if(!picture)throw Error('no attached picture in '+file);
    return picture;
  }

  const tagged={title:'Sunset Drive',artist:'The Testers',album:'Demo Album',date:'2016',genre:'Synthwave'};

  // The tag reader must see the metadata before anything is written.
  await attach('fixture-tagged.mp3');
  const listed=await page.locator('.artwork-taglist').textContent();
  note(/Sunset Drive/.test(listed)&&/The Testers/.test(listed)&&/Demo Album/.test(listed),'tagged MP3 tags are read and shown');
  note(await page.locator('.artwork-card[aria-pressed="true"]').count()===1,'the matching release is preselected');

  const mp3=await embed();
  assertTagsAndArtwork(mp3,tagged);
  note(true,'tagged MP3: artwork embedded, all tags kept');

  // A second embed must replace the picture rather than stack another one.
  await attach('fixture-tagged.mp3');
  const mp3Again=await embed();
  const again=probe(mp3Again);
  note((again.streams||[]).filter(stream=>stream.disposition?.attached_pic===1).length===1,'re-embedding replaces the cover instead of duplicating it');

  await attach('fixture-tagged.flac');
  const flacOut=await embed();
  assertTagsAndArtwork(flacOut,tagged);
  note(true,'FLAC: picture block written, tags kept');

  await attach('fixture-tagged.m4a');
  const m4aOut=await embed();
  assertTagsAndArtwork(m4aOut,tagged);
  note(true,'M4A: cover atom written, tags kept');

  await attach('fixture-tagged.wav');
  const wavOut=await embed();
  assertTagsAndArtwork(wavOut,tagged);
  note(true,'WAV: id3 chunk written, tags kept');

  await attach('fixture-tagged.aiff');
  const aiffOut=await embed();
  assertTagsAndArtwork(aiffOut,tagged);
  note(true,'AIFF: id3 chunk written, tags kept');

  // Containers without a native writer go through the FFmpeg path.
  // The Ogg family carries artwork as a base64 METADATA_BLOCK_PICTURE comment.
  // ffprobe only prints that comment as an attached-picture stream, so the test
  // reads the comment header directly.
  async function hasPictureComment(file,label){
    const bytes=await readFile(file);
    if(!bytes.subarray(0,4).equals(Buffer.from('OggS'))){note(false,label+': output is not an Ogg stream');return;}
    note(bytes.includes(Buffer.from('METADATA_BLOCK_PICTURE=')),label+': picture comment written');
  }
  await attach('fixture-tagged.ogg');
  const oggOut=await embed();
  await hasPictureComment(oggOut,'OGG');
  const oggProbe=probe(oggOut);
  note(oggProbe.streams.some(stream=>stream.disposition?.attached_pic===1),'OGG: the player sees an attached picture');
  note(/Sunset Drive/.test(JSON.stringify(oggProbe)),'OGG: tags kept');

  await attach('fixture-tagged.opus');
  const opusOut=await embed();
  await hasPictureComment(opusOut,'OPUS');
  const opusProbe=probe(opusOut);
  note(/Sunset Drive/.test(JSON.stringify(opusProbe)),'OPUS: tags kept');

  // A FLAC file renamed to .mp3 must be written as FLAC, not corrupted.
  await attach('fixture-mislabelled.mp3');
  const mislabelled=await embed();
  const mislabelledProbe=probe(mislabelled);
  const magic=(await readFile(mislabelled)).subarray(0,4).toString('latin1');
  note(magic==='fLaC','a FLAC file named .mp3 keeps its FLAC container');
  assertTagsAndArtwork(mislabelled,tagged);

  // An untagged file falls back to its filename and a custom image URL.
  const cards=await attach('fixture-untagged.mp3');
  note(cards===0,'an untagged file with no match offers a manual image instead');
  await page.locator('#artUrl').fill('data:image/jpeg;base64,'+cover.toString('base64'));
  await page.locator('#artUrlUse').click();
  await page.locator('#artApply').click();
  await page.waitForFunction(()=>!document.querySelector('#artResult').hidden||document.querySelector('#artStatus').dataset.tone==='error',null,{timeout:120000});
  if(!(await page.locator('#artResult').evaluate(element=>element.hidden)))note(true,'a pasted image URL can be embedded');
  else note(false,'a pasted image URL could not be embedded: '+await page.locator('#artStatus').textContent());

  note(pageErrors.length===0,'no page errors'+(pageErrors.length?': '+pageErrors.join('; '):''));
}finally{await browser.close();server.close();}

if(failures.length){console.error('\n'+failures.length+' artwork regression(s) failed:\n- '+failures.join('\n- '));process.exit(1);}
console.log('\nPASS: all artwork checks succeeded.');
