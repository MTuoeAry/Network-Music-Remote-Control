import { legacyBindingTokens, saveCloudBinding, clearBinding } from './storage';

export async function cloudRequest(base: string,path: string,init?: RequestInit): Promise<any> {
  const response=await fetch(base+path,{...init,credentials:'same-origin',signal:AbortSignal.timeout(10_000),headers:{'Content-Type':'application/json',...init?.headers}});
  const result=await response.json();
  if(!response.ok)throw Object.assign(new Error(result.message??'云端连接失败'),{status:response.status, code:result.error});
  return result;
}
export async function restoreCloudSession(base: string): Promise<boolean> {
  if(new URL(base).origin!==location.origin)throw new Error('云端控制页必须使用同源服务');
  try {
    const session=await cloudRequest(base,'/api/session');saveCloudBinding(session.deviceName);return true;
  } catch(error:any) {
    if(error.status!==401)throw error;
    for(const token of legacyBindingTokens()) {
      try {
        await cloudRequest(base,'/api/session',{method:'POST',body:JSON.stringify({bindingToken:token})});
      } catch (migration: any) {
        if (migration.status === 401) continue;
        // 只有会话已失效且服务明确关闭旧授权迁移，才能直接回到配对流程。
        // 其他 403 和暂时的网络故障仍保留本地恢复信息。
        if (migration.status === 403 && migration.code === 'MIGRATION_DISABLED') break;
        throw migration;
      }
      // Only retire legacy recovery data after the browser actually sends back
      // the new HttpOnly cookie. A successful POST alone is not persistence.
      let session:any;
      try { session=await cloudRequest(base,'/api/session'); }
      catch { throw new Error('浏览器尚未保存新授权，请关闭页面后重新打开。原授权已保留，无需解绑。'); }
      saveCloudBinding(session.deviceName);return true;
    }
    clearBinding();return false;
  }
}
export async function pairCloud(base: string,code: string,name: string,onPending:(message:string)=>void): Promise<{ok:boolean;error?:string}> {
  try {
    const request=await cloudRequest(base,'/api/pair',{method:'POST',body:JSON.stringify({pairingCode:code,clientName:name})});
    onPending(`核对码 ${request.verifyCode}，请在电脑上确认此次绑定。`);
    while(Date.now()<request.expiresAt) {
      await new Promise(r=>setTimeout(r,1500));
      const status=await cloudRequest(base,'/api/pair/status');
      if(status.status==='approved') {saveCloudBinding(status.deviceName);return {ok:true};}
      if(status.status==='rejected')return {ok:false,error:'电脑已拒绝此次绑定'};
    }
    return {ok:false,error:'配对已过期，请在电脑上重新生成'};
  }catch(error:any){return {ok:false,error:error.message??'绑定失败，请重试'};}
}
