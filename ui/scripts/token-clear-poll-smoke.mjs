import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";
let gate, started, clears=0;
const stored={enabled:true,available:true,cutoff:0,sources:{},snapshot:{version:1,today:"2026-11-16",days:[{date:"2026-11-16",model:"fixture",source:"default",input_tokens:15,output_tokens:10,requests:1}]}};
const {browser,page,errors}=await createWorkbench({beforeNavigate:async page=>{
  await page.clock.install();
  await page.route("**/api/token-usage",async route=>{
    const body=route.request().postDataJSON();
    if(!body && gate){const waiting=gate; gate=null; started(); await waiting;}
    if(body?.action==="clear"){clears++;stored.snapshot.days=[];}
    return route.fulfill({json:stored});
  });
}});
try {
  page.setDefaultTimeout(4500);
  await page.getByRole("button",{name:/^账户菜单，/}).click();
  await page.getByRole("menuitem",{name:"设置",exact:true}).click();
  const panel=page.getByRole("region",{name:"Claude 本地用量",exact:true});
  await panel.getByRole("heading",{name:"2026 年活动"}).waitFor();
  await panel.locator(".token-settings summary").click();
  const clear=panel.getByRole("button",{name:"清除统计",exact:true});
  const dialog=page.getByRole("dialog");
  for(const accept of [false,true]){
    await clear.click();
    await dialog.waitFor();
    let release;
    gate=new Promise(resolve=>{release=resolve;});
    const readStarted=new Promise(resolve=>{started=resolve;});
    try{
      await page.clock.fastForward(15000);
      await readStarted;
      await dialog.getByRole("button",{name:accept?"清除统计":"取消",exact:true}).click();
      await dialog.waitFor({state:"hidden"});
      assert.equal(clears,0,"wait for the existing read");
    }finally{release();}
    if(accept)await panel.getByText(/^尚无可统计的 Token 记录/).waitFor();
    else await panel.getByRole("button",{name:"刷新统计",exact:true}).waitFor();
  }
  assert.equal(clears,1,"the confirmed clear must be submitted exactly once");
  assert.deepEqual(errors,[]);
  console.log("Confirmed clear waits for periodic read and is sent exactly once; cancellation never submits.");
}finally{await browser.close();}
