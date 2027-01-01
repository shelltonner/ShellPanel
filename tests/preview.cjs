// Capture only the offline demo. Never take a screenshot of a paired machine.
const {chromium} = require('playwright');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const assert = require('node:assert/strict');
const live=process.env.SP_TEST_URI;
(async () => {
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome'});
  try {
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(6000);
    await page.goto(live || pathToFileURL(path.resolve(__dirname,'../web/index.html')).href);
    await page.locator('#workspace').waitFor();
    await page.evaluate(()=>document.fonts.ready);
    await page.waitForFunction(()=>[...document.fonts].filter(f=>f.status==='loaded').length>=3);
    if(!live){
      await page.screenshot({path:'review-output/editor.png',fullPage:true});
      await page.click('#viewSaved');
      await page.waitForFunction(()=>document.querySelector('#savedPanel').getBoundingClientRect().width>0);
      await page.locator('#savedPanel').screenshot({path:'review-output/display.png'});
      await page.click('#next');
      await page.locator('#savedPanel').screenshot({path:'review-output/games.png'});
      await page.keyboard.press('Escape');
    }
    await page.click('#readouts > button:first-child');
    const before=await page.locator('#first').inputValue();
    const next=before==='TCPU'?'TGPU1':'TCPU';
    await page.selectOption('#first',next);
    assert(await page.isEnabled('#saveAll'));
    const saved=live?page.waitForResponse(r=>r.url().endsWith('/api/save')):null;
    await page.click('#saveAll');
    if(live){
      assert.equal((await saved).status(),200);
      await page.reload();
      await page.click('#readouts > button:first-child');
      assert.equal(await page.locator('#first').inputValue(),next);
    }
    assert.deepEqual(errors,[]);
    console.log(live?'Embedded editor: load, fonts, save, reload passed':'Demo: editor, phone, switch and edit passed');
  } finally {await browser.close();}
})().catch(e=>{console.error(e.message.replace(/#[a-f0-9]{64}/g,'#…'));process.exitCode=1;});
