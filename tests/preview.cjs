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
      assert.equal(await page.locator('#pages button').allTextContents().then(items=>items.join('')), '123');
      await page.screenshot({path:'review-output/editor.png',fullPage:true});
      await page.click('#viewSaved');
      await page.waitForFunction(()=>document.querySelector('#savedPanel').getBoundingClientRect().width>0);
      await page.locator('#savedPanel').screenshot({path:'review-output/display.png'});
      await page.click('#next');
      await page.locator('#savedPanel').screenshot({path:'review-output/games.png'});
      await page.keyboard.press('Escape');
      await page.click('#openVoice');
      await page.selectOption('#hotkey','V');
      await page.click('#hotkeyMods [data-mod="Ctrl"]');
      await page.click('#hotkeyMods [data-mod="Shift"]');
      await page.locator('#sheet').screenshot({path:'review-output/hotkey.png'});
      await page.click('#voiceBox [data-close]');
      assert(await page.isDisabled('#saveAll'));
    }
    await page.click('#readouts > button:first-child');
    const before=await page.locator('#first').inputValue();
    const next=before==='TCPU'?'TGPU1':'TCPU';
    await page.selectOption('#first',next);
    assert(await page.isEnabled('#saveAll'));
    await page.click('#firstEdit');
    await page.fill('#alias','已标记');
    await page.click('#addSensor');
    assert((await page.locator('#first option:checked').textContent()).includes('已标记'));
    const saved=live?page.waitForResponse(r=>r.url().endsWith('/api/save')):null;
    await page.click('#saveAll');
    if(live){
      const response=await saved;
      assert.equal(response.status(),200);
      assert.deepEqual((await response.json()).aliases, {[next]:'已标记'});
      await page.reload();
      await page.click('#readouts > button:first-child');
      await page.click('#firstEdit');
      assert.equal(await page.inputValue('#alias'), '已标记');
      await page.click('#sensorForm [data-close]');
      assert.equal(await page.locator('#first').inputValue(),next);
      // Embedded.cs starts the executable with a new, isolated profile and voice disabled.
      await page.click('#openVoice');
      assert.equal(await page.isChecked('#enabled'),false);
      const value=()=>page.locator('#hotkeyValue').innerText().then(s=>s.replace(/\s/g,''));
      assert.equal(await value(),'F8');
      const lease=page.waitForResponse(r=>r.url().endsWith('/api/hotkey-capture'));
      await page.click('#captureHotkey');
      assert.equal((await lease).status(),200);
      await page.locator('#captureHotkey').filter({hasText:'取消'}).waitFor();
      const release=page.waitForResponse(r=>r.url().endsWith('/api/hotkey-release'));
      await page.keyboard.press('Control+Shift+V');
      assert.equal((await release).status(),200);
      assert.equal(await value(),'Ctrl+Shift+V');
      await page.click('#voiceBox button.primary');
      assert(await page.isEnabled('#saveAll'));
      const saveKey=page.waitForResponse(r=>r.url().endsWith('/api/save'));
      await page.click('#saveAll');
      const result=await saveKey;
      assert.equal(result.status(),200);
      const config=await result.json();
      assert.equal(config.voice,false);
      assert.equal(config.hotkey,'Ctrl+Shift+V');
      await page.reload();
      await page.click('#openVoice');
      assert.equal(await value(),'Ctrl+Shift+V');
      assert.equal(await page.isChecked('#enabled'),false);
      await page.click('#voiceBox [data-close]');
    }
    assert.deepEqual(errors,[]);
    console.log(live?'Embedded editor: load, fonts, preset save, hotkey capture and reload passed':'Demo: editor, phone, switch and edit passed');
  } finally {await browser.close();}
})().catch(e=>{console.error(e.message.replace(/#[a-f0-9]{64}/g,'#…'));process.exitCode=1;});
