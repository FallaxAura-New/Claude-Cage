import assert from "node:assert/strict";
import {createWorkbench} from "./workbench-fixture.mjs";
let allocation={automatic:false,memory_gib:4,cpus:2,disk_gib:24};
const writes=[];
const {browser,page,errors}=await createWorkbench({beforeNavigate:async page=>{
  await page.clock.install();
  await page.route("**/api/environment/resources",async route=>{
    if(route.request().method()==="POST"){
      const body=route.request().postDataJSON();writes.push(body.allocation);allocation=body.allocation;return route.fulfill({json:{ok:true}});
    }
    return route.fulfill({json:{...allocation,configured_memory_bytes:8*2**30,configured_cpus:6,recommended_memory_bytes:8*2**30,recommended_cpus:6,half_memory_gib:12,half_cpus:6,max_memory_gib:18,max_cpus:9}});
  });
}});
try{
  page.setDefaultTimeout(7000);
  await page.getByRole("button",{name:"设置",exact:true}).click();
  await page.getByRole("navigation",{name:"设置分组"}).getByRole("button",{name:"环境与恢复",exact:true}).click();
  const memory=page.getByLabel("内存上限（GiB）",{exact:true}),cpus=page.getByLabel("CPU 逻辑核心数",{exact:true});
  const save=page.getByRole("button",{name:"保存资源配置",exact:true});
  await memory.waitFor();
  assert.equal(await memory.inputValue(),"4");
  assert.equal(await save.isDisabled(),true);
  async function peer(next){
    allocation={...allocation,...next};
    const response=page.waitForResponse(r=>r.url().endsWith("/api/environment/resources") && r.request().method()==="GET" && r.ok());
    await page.clock.fastForward(4100);await response;
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  }
  await peer({memory_gib:6,cpus:3});
  assert.equal(await memory.inputValue(),"6");
  assert.equal(await cpus.inputValue(),"3");
  assert.equal(await save.isDisabled(),true);
  await memory.fill("5");
  await peer({cpus:4});
  assert.equal(await memory.inputValue(),"5");
  assert.equal(await cpus.inputValue(),"4");
  assert.equal(await save.isEnabled(),true);
  await save.click();
  await page.getByText("已保存，下次启动环境时生效。",{exact:true}).waitFor();
  assert.deepEqual(writes,[{automatic:false,memory_gib:5,cpus:4,disk_gib:24}]);
  assert.deepEqual(errors,[]);
  console.log("Unedited resource fields follow external saves while an actual user draft is preserved.");
}finally{await browser.close();}
