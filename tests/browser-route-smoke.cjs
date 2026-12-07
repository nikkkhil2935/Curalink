const assert = require('node:assert/strict');
const { chromium } = require(process.env.SMOKE_PLAYWRIGHT);
(async () => {
  const browser=await chromium.launch({headless:true});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844}});
    const base='http://127.0.0.1:4173';
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    // All external services are isolated; use only fixture routes.
    await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
    let calls=0;
    await page.route('**/api/workspace/access',async route=>{
      calls++;
      assert.equal(route.request().headers().authorization,'Bearer invalid-fixture');
      await route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({error:'Workspace access denied'})});
    });
    await page.goto(base+'/research/111111111111111111111111');
    await page.getByRole('heading',{name:'Unlock research workspace'}).waitFor();
    await page.getByLabel('Access token').fill('invalid-fixture');
    await page.getByRole('button',{name:'Unlock',exact:true}).click();
    await page.getByRole('alert').filter({hasText:'Unable to unlock workspace'}).waitFor();
    assert.equal(calls,1);
    assert.equal(await page.getByRole('heading',{name:'Unlock research workspace'}).count(),1);
    assert.deepEqual(errors,[]);
    console.log('Browser route smoke passed');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
