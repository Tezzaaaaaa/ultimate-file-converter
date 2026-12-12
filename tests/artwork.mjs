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
  // Apple Music's store catalogue, as browsed by the Apple Music Artwork Finder.
  // The response is served at 100 px the way Apple returns it; the app has to ask
  // for the 3000 px file itself.
  const appleSearches=[];
  const jsonpLoads=[];
  // Apple's store API does not always allow a cross-origin fetch. Those requests
  // are aborted here so the JSONP fallback is the only way through, exactly as in
  // a browser that is blocked.
  // The artist's discography: deliberately includes releases whose names have
  // nothing to do with the search, plus one album by someone else to be rejected.
  const discography=[
    {collectionName:'Midnight City',artistName:'Obscure Act',releaseDate:'2019-01-01T07:00:00Z',artworkUrl100:'https://artwork.test/apple/100x100bb.jpg'},
    {collectionName:'Neon Lights',artistName:'Obscure Act',releaseDate:'2020-02-01T07:00:00Z',artworkUrl100:'https://artwork.test/apple/100x100bb.jpg'},
    {collectionName:'Greatest Hits',artistName:'Obscure Act',releaseDate:'2021-03-01T07:00:00Z',artworkUrl100:'https://artwork.test/apple/100x100bb.jpg'},
    {collectionName:'Live at the Basement',artistName:'Obscure Act',releaseDate:'2022-04-01T07:00:00Z',artworkUrl100:'https://artwork.test/apple/100x100bb.jpg'},
    {collectionName:'Wrong Record',artistName:'Other Band',releaseDate:'2018-01-01T07:00:00Z',artworkUrl100:'https://artwork.test/apple/100x100bb.jpg'}
  ];
  let blockFetch=true;
  await context.route('https://itunes.apple.com/**',async route=>{
    if(blockFetch && route.request().resourceType()==='fetch'){return route.abort();}
    if(route.request().resourceType()!=='fetch')jsonpLoads.push(route.request().url());
    const url=new URL(route.request().url());
    appleSearches.push(url);
    // JSONP and plain responses have to match: a script load with a raw JSON body
    // is a syntax error, so the callback branch below answers both.
    if(url.searchParams.get('callback')){
      const entity=url.searchParams.get('entity');
      const term=(url.searchParams.get('term')||'').toLowerCase();
      const callback=url.searchParams.get('callback');
      const wrap=results=>route.fulfill({status:200,contentType:'text/javascript',body:callback+'('+JSON.stringify({resultCount:results.length,results})+');'});
      if(entity==='album'&&/^obscure act$/.test(term))return wrap(discography);
      if(url.pathname.endsWith('/lookup'))return wrap([{trackName:'Sunset Drive',artistName:'The Testers',collectionName:'Demo Album',releaseDate:'2016-05-01T07:00:00Z',artworkUrl100:'https://artwork.test/apple/100x100bb.jpg'}]);
      if(entity==='song'){
        // A vague term ("2024 05 01") must not match: real services do return
        // junk for those, and the tool has to reject it.
        return wrap(/sunset drive/.test(term)?[{trackName:'Sunset Drive',artistName:'The Testers',collectionName:'Demo Album',releaseDate:'2016-05-01T07:00:00Z',artworkUrl100:'https://artwork.test/apple/100x100bb.jpg'}]:[]);
      }
      if(entity==='album'&&/neon lights/.test(term))return wrap([{collectionName:'Midnight City',artistName:'Obscure Act',releaseDate:'2019-01-01T07:00:00Z',artworkUrl100:'https://artwork.test/apple/100x100bb.jpg'}]);
      return wrap([]);
    }
    const entity=url.searchParams.get('entity');
    const term=(url.searchParams.get('term')||'').toLowerCase();
    if(entity==='song'){
      if(!/sunset drive/.test(term))return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({resultCount:0,results:[]})});
      return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({resultCount:1,results:[
        {trackName:'Sunset Drive',artistName:'The Testers',collectionName:'Demo Album',releaseDate:'2016-05-01T07:00:00Z',artworkUrl100:'https://artwork.test/apple/100x100bb.jpg'}
      ]})});
    }
    if(entity==='album'&&/^obscure act$/.test(term))return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({resultCount:discography.length,results:discography})});
    if(entity==='album'){
      // Only the album search knows "Some Other Record"; the song search does not,
      // so the album and artist fallbacks still get exercised.
      if(term.includes('other'))return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({resultCount:0,results:[]})});
      // The typed search: "Neon Lights" by Obscure Act lives on "Midnight City".
      // Note the album name does not contain the title, so only a real
      // artist+title agreement gets this through the filter.
      if(/neon lights/.test(term)){
        return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({resultCount:1,results:[
          {collectionName:'Midnight City',artistName:'Obscure Act',releaseDate:'2019-01-01T07:00:00Z',artworkUrl100:'https://artwork.test/apple/100x100bb.jpg'}
        ]})});
      }
      return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({resultCount:0,results:[]})});
    }
    return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({resultCount:0,results:[]})});
  });
  await context.route('https://musicbrainz.org/**',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({recordings:[
    {title:'Sunset Drive',artistCredit:[{name:'The Testers'}],releases:[{id:'11111111-2222-3333-4444-555555555555',title:'Demo Album',date:'2016'}]}
  ]})}));
  await context.route('https://api.deezer.com/**',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({data:[{title:'Demo Album',artist:{name:'The Testers'},cover_xl:'https://artwork.test/deezer/cover.jpg'}]})}));
  await context.route('https://en.wikipedia.org/**',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({query:{pages:{1:{title:'Demo Album',thumbnail:{source:'https://artwork.test/wiki/cover.jpg',width:900}}}}})}));
  await context.route('https://coverartarchive.org/**',route=>route.fulfill({status:200,contentType:'image/jpeg',body:cover}));
  await context.route('https://artwork.test/**',route=>route.fulfill({status:200,contentType:'image/jpeg',body:cover}));

  await page.goto('http://127.0.0.1:4175/',{waitUntil:'domcontentloaded',timeout:60000});

  await page.locator('.directory-card[href="#artwork"]').click();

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
  note(appleSearches.length>0,'Apple Music is searched for the file\'s tags');
  note(appleSearches.every(url=>!url.hostname.includes('api.music.apple.com')),'Apple searches use the keyless store catalogue (no token)');
  note(jsonpLoads.length>0,'a blocked Apple fetch falls back to a JSONP script load');
  note(jsonpLoads.every(url=>url.includes('callback=')),'the JSONP fallback asks for a callback');
  note(jsonpLoads.every(url=>(url.match(/callback=/g)||[]).length===1),'the JSONP fallback never wraps a callback twice');
  const appleCards=await page.locator('.artwork-card img').evaluateAll(images=>images.map(image=>image.getAttribute('src')));
  note(appleCards.every(src=>/3000x3000bb\.jpg$/.test(src)||!src.includes('artwork.test/apple')),
    'Apple artwork is requested at 3000 px instead of the 100 px thumbnail');
  const searchPrefill=await page.evaluate(()=>[
    document.querySelector('#artSearchTitle').value,
    document.querySelector('#artSearchArtist').value,
    document.querySelector('#artSearchAlbum').value
  ]);
  note(searchPrefill[0]==='Sunset Drive'&&searchPrefill[1]==='The Testers'&&searchPrefill[2]==='Demo Album',
    'the search fields are pre-filled with the song title, artist and album');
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

  // Nothing matches: the tool has to ask for the text and then find the cover
  // once it is typed in. This is the case the Apple Music Artwork Finder exists
  // for, so it is the one that must never dead-end.
  const cards=await attach('fixture-untagged.mp3');
  note(cards===0,'an untagged file with no match asks for the song details');
  note((await page.locator('#artSearchTitle').inputValue())==='' && (await page.locator('#artSearchAlbum').inputValue())==='',
    'an untagged file starts with no invented title or album');
  const searchVisible=await page.locator('#artSearch').isVisible();
  note(searchVisible,'the song title, artist and album fields are offered when the lookup fails');
  note(/Not enough detail to search with|Type the song title and artist/.test(await page.locator('#artStatus').textContent()+await page.locator('#artSearchHint').textContent()),
    'the failure message says what to type, instead of showing random covers');
  note(await page.locator('.artwork-card').count()===0, 'no random covers are offered for a vague file');
  await page.locator('#artSearchTitle').fill('Neon Lights');
  await page.locator('#artSearchArtist').fill('Obscure Act');
  await page.locator('#artSearchGo').click();
  await page.waitForFunction(()=>document.querySelectorAll('.artwork-card').length>0,null,{timeout:60000});
  note(await page.locator('.artwork-card').count()>0,'correcting the text finds the cover');
  const typedSearches=appleSearches.filter(url=>(url.searchParams.get('term')||'').toLowerCase().includes('neon lights'));
  note(typedSearches.length>0&&typedSearches.every(url=>!(url.searchParams.get('term')||'').includes('Demo Album')),
    'no stale album name from a previous file leaks into the new search');
  await page.locator('.artwork-card').first().click();
  await page.locator('#artApply').click();
  await page.waitForFunction(()=>!document.querySelector('#artResult').hidden||document.querySelector('#artStatus').dataset.tone==='error',null,{timeout:120000});
  note(!(await page.locator('#artResult').evaluate(element=>element.hidden)),'the cover found from typed details can be embedded');

  // Junk rejection: a well-tagged file queried against providers that return
  // same-titled releases by other artists must show only the real match, and a
  // title-only file must show nothing at all rather than random covers.
  await attach('fixture-tagged.mp3');
  const grid=await page.locator('.artwork-card small').allTextContents();
  note(grid.length>0,'the real match is still found');
  note(grid.every(text=>/The Testers/.test(text)),'covers by other artists with a similar title are rejected');
  // The ranking rules themselves are unit-tested in tests/artwork-units.mjs;
  // here the point is that the grid the browser shows obeys them.

  // Browsing: an artist on its own lists every album by that artist.
  await page.locator('#artSearchTitle').fill('');
  await page.locator('#artSearchAlbum').fill('');
  await page.locator('#artSearchArtist').fill('Obscure Act');
  await page.locator('#artSearchGo').click();
  await page.waitForFunction(()=>document.querySelectorAll('.artwork-card').length>1,null,{timeout:60000});
  const browsed=await page.locator('.artwork-card b').allTextContents();
  note(browsed.length>=4,'searching an artist lists every album, not just one match: '+browsed.join(', '));
  note(browsed.includes('Live at the Basement')&&browsed.includes('Greatest Hits'),
    'albums with unrelated names are included when browsing an artist');
  const browsedArtists=await page.locator('.artwork-card small').allTextContents();
  note(browsedArtists.every(text=>/Obscure Act/.test(text)),'every browsed cover is by that artist');
  note(!browsed.includes('Wrong Record'),'another artist\'s album is not mixed into the discography');
  note(await page.locator('.artwork-card[aria-pressed="true"]').count()===0,'browsing preselects nothing, so nothing is replaced by accident');
  note(/Every release found for Obscure Act/.test(await page.locator('#artCandidatesTitle').textContent()),
    'the heading says it is listing releases for that artist');
  note(!/fixture-untagged/.test(await page.locator('#artCandidatesTitle').textContent()),
    'the heading describes the search, not the filename');

  // A pasted Apple Music link takes its artwork straight from that release.
  await attach('fixture-untagged.mp3');
  await page.locator('#artAppleUrl').fill('https://music.apple.com/gb/album/demo-album/1361152002?i=1361152127');
  await page.locator('#artAppleUse').click();
  await page.waitForFunction(()=>document.querySelectorAll('.artwork-card').length>0||document.querySelector('#artStatus').dataset.tone==='error',null,{timeout:60000});
  note(await page.locator('.artwork-card').count()>0,'an Apple Music link fetches its artwork');
  note([...appleSearches.map(url=>url.toString()),...jsonpLoads].some(url=>/lookup\?id=1361152127/.test(url)),
    'the track ID from the Apple Music link is looked up');

  // A custom image URL is still the last resort.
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
