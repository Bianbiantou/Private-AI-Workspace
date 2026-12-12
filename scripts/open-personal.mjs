import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const root=resolve(import.meta.dirname,'..');
const url='http://127.0.0.1:4310/';

export async function ready(read=fetch) {
  let response;
  try { response=await read(url+'api/state',{signal:AbortSignal.timeout(3000),redirect:'error'}); }
  catch(error) {
    if(error.cause?.code==='ECONNREFUSED')return false;
    throw new Error('无法确认本机 4310 端口的服务。请检查服务状态。');
  }
  if (response.ok && response.headers.get('content-type')?.startsWith('application/json')) {
    const data=await response.json();
    if(data.direct===true && Array.isArray(data.models))return true;
  }
  throw new Error('本机 4310 端口正在用于其他服务，请先检查。');
}

async function start() {
  if(process.platform!=='win32')throw new Error('请在终端使用 pnpm start:local。');
  if(!await ready()){
    if(!['rich.js','rich.css'].every(file=>existsSync(join(root,'public',file)))) {
      throw new Error('请先在项目目录运行 pnpm install --frozen-lockfile 和 pnpm build。');
    }
    console.log('个人工作台仅供本人使用。请保留此窗口，按 Ctrl+C 可停止服务。');
    const child=spawn(process.execPath,['server.mjs','--app-server'],{
      cwd:root,stdio:'inherit',windowsHide:true,env:{...process.env,PAW_PORT:'4310'}
    });
    let failed=false;
    child.once('error',()=>{failed=true;});
    for(let attempt=0;attempt<45;attempt++) {
      await delay(250);
      if(failed || child.exitCode!==null)throw new Error('启动失败，请检查上方错误信息。');
      if(await ready())break;
      if(attempt===44)throw new Error('启动较慢，请稍后打开 '+url);
    }
  }
  console.log('个人工作台 '+url);
  const browser=spawn(join(process.env.SystemRoot,'explorer.exe'),[url],{stdio:'ignore',windowsHide:true});
  browser.on('error',()=>console.error('请在浏览器里打开 '+url));
  browser.unref();
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  await start().catch(error=>{console.error(error.message);process.exitCode=1;});
}
