import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";
let version="1.0.0", gate, started, oldError=false;
const {browser,page,state,errors}=await createWorkbench({beforeNavigate:async page=>{
  await page.clock.install();
  await page.route("**/api/environment/versions",async route=>{
    const snapshot=version;
    if(gate){const waiting=gate;gate=null;started();await waiting;if(oldError)return route.fulfill({status:503,body:"obsolete error"});}
    return route.fulfill({json:{controller:{version:snapshot},components:{status:"current"}}});
  });
}});
try {
  page.setDefaultTimeout(7000);
  await page.getByRole("button",{name:"设置",exact:true}).click();
  await page.getByRole("navigation",{name:"设置分组"}).getByRole("button",{name:"环境与恢复",exact:true}).click();
  const panel=page.getByRole("region",{name:"环境版本"});
  await panel.getByText(version,{exact:true}).waitFor();
  for(const failure of [false]){
    oldError=failure;
    let release;
    gate=new Promise(resolve=>{release=resolve;});
    const startedRead=new Promise(resolve=>{started=resolve;});
    try {
      await panel.getByRole("button",{name:"刷新版本",exact:true}).click();
      await startedRead;
      version=failure?"3.0.0":"2.0.0";
      state.status.job={...state.status.job,id:"fixture",running:!state.status.job.running};
      await page.clock.fastForward(5000);
      await panel.getByText(version,{exact:true}).waitFor();
    } finally { release(); }
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    // Allow the deferred HTTP delivery to settle without advancing periodic polls.
    await page.waitForTimeout(50);
    assert.equal(await panel.getByText(version,{exact:true}).count(),1);
    assert.equal(await panel.getByText("obsolete error",{exact:true}).count(),0);
  }
  assert.deepEqual(errors,[]);
  console.log("A stale manual version response cannot overwrite newer lifecycle results .");
}finally{await browser.close();}
