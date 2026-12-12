import {spawn, execFile} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {existsSync, lstatSync, readFileSync, mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const root = import.meta.dirname;
const exec = promisify(execFile);
export const image = 'python@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7';
export const maxInput = 16 * 1024 * 1024;
export const maxOutput = 8 * 1024 * 1024;
export const actions = {
  summary: ['csv', 'tsv', 'xlsx'],
  convert: ['csv', 'tsv', 'xlsx'],
  extract: ['pdf', 'docx'],
  checksum: ['*']
};
export function supported(kind, ext) {
  return Object.hasOwn(actions, kind) && (kind === 'checksum' || actions[kind].includes(ext));
}

const restrictions = [
  '--rm', '--pull=never', '--network=none', '--cap-drop=ALL', '--security-opt=no-new-privileges',
  '--read-only', '--user=65532:65532', '--memory=384m', '--memory-swap=384m', '--cpus=0.75',
  '--pids-limit=48', '--ulimit=nofile=96:96', '--log-driver=none',
  '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=96m,mode=1777'
];
const outputs = {summary:['summary.csv'], convert:['converted.xlsx','converted.csv'], extract:['content.txt'], checksum:['checksum.txt']};
const offline = '离线容器尚未就绪，请联系管理员检查服务。';
export class TaskError extends Error {}
// Only raised before the task or its input has been sent. The queue can safely keep that row pending.
export class IsolationError extends TaskError {}

export function isolated(info) {
  return info?.uid === 65532 && info.gid === 65532 && Array.isArray(info.groups) &&
    info.groups.every(group => group === 65532) && Array.isArray(info.net) && info.net.length === 1 &&
    info.net[0] === 'lo' && info.caps === 0 && info.seccomp === 2 && info.noNewPrivileges === 1 &&
    info.rootReadonly === true && info.temporary === true && JSON.stringify(info.nofile) === '[96,96]' &&
    JSON.stringify(info.limits) === '["75000 100000","402653184","0","48"]';
}

function wheels() {
  return JSON.parse(readFileSync(join(root,'scripts','worker-wheels.json'),'utf8')).map(({name,sha256}) => {
    const bytes = readFileSync(join(root,'runtime','paw-wheels',name + '.whl'));
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new TaskError('离线工具校验失败。');
    return bytes;
  });
}

// Only fixed program text is passed on the command line. All private data travels over stdin.
// There are no bind mounts, environment passthrough, published ports, or user-provided commands.
export function containerArgs(name, program) {
  return ['run', '--name=' + name, ...restrictions, '-i', image, 'python', '-I', '-B', '-c', program];
}

function resultOf(kind, result) {
  if (typeof result.error === 'string' && result.error.length <= 120) throw new TaskError(result.error);
  const invalid = () => { throw new TaskError('文件处理结果无效。'); };
  if (typeof result.summary !== 'string' || result.summary.length > 200 || !Array.isArray(result.files) ||
      result.files.length !== 1 || !outputs[kind].includes(result.files[0]?.name)) invalid();
  const {name,base64} = result.files[0];
  if (typeof base64 !== 'string') invalid();
  const bytes = Buffer.from(base64, 'base64');
  if (!bytes.length || bytes.length > maxOutput) invalid();
  const text = typeof result.text === 'string' ? result.text.slice(0, 1200) : undefined;
  const preview = Array.isArray(result.preview) ? result.preview.slice(0, 13)
    .map(row => row.slice(0, 8).map(value => String(value).slice(0, 160))) : undefined;
  return {summary:result.summary, text, preview, name, bytes};
}

export class DockerRunner {
  constructor() {
    this.status = {ready:false, message:offline};
    this.bin = join(homedir(), '.local/share/paw/docker-29.10.2/docker');
    const config = join(root,'runtime','paw-docker-cli');
    mkdirSync(config, {recursive:true, mode:0o700});
    this.options = {env:{PATH:'/usr/bin:/bin', DOCKER_CONFIG:config,
      DOCKER_HOST:'unix:///run/user/' + process.getuid?.() + '/paw-docker.sock'}, windowsHide:true};
  }
  async check() {
    if (this.checking) return this.checking;
    this.status = {ready:false, message:'正在检查离线容器…'};
    this.checking = this.#probe().then(() => this.status = {ready:true, message:'离线容器已就绪'})
      .catch(error => this.status = {ready:false, message:error instanceof TaskError ? error.message : offline})
      .finally(() => { this.checking = null; });
    return this.checking;
  }
  async #probe() {
    if (process.platform !== 'linux' || !process.getuid() || !existsSync(this.bin)) throw new TaskError(offline);
    const socket = lstatSync(this.options.env.DOCKER_HOST.slice(7));
    if (!socket.isSocket() || socket.uid !== process.getuid()) throw new TaskError(offline);
    const {stdout} = await exec(this.bin, ['info','--format','{{json .SecurityOptions}}'], {...this.options,timeout:8000});
    if (!JSON.parse(stdout).includes('name=rootless')) throw new TaskError('需要 Rootless Docker。');
    this.program = readFileSync(join(root,'scripts','file-task.py'),'utf8');
    this.packages = wheels();
    const info = await this.#invoke('probe', '', Buffer.alloc(0));
    if (!info.loaded) throw new TaskError('离线工具加载失败。');
    return info;
  }
  async run({kind, ext, bytes, signal}) {
    if (!this.status.ready) throw new TaskError(offline);
    if (!supported(kind, ext) || !Buffer.isBuffer(bytes) || !bytes.length || bytes.length > maxInput) {
      throw new TaskError('不支持的文件或任务。');
    }
    const result = await this.#invoke(kind, kind === 'checksum' ? '' : ext, bytes, signal);
    return resultOf(kind, result);
  }
  #invoke(kind, ext, bytes, signal) {
    if (signal?.aborted) throw new TaskError('任务已中断。');
    const name = 'paw-task-' + randomUUID();
    const metadata = {kind, ext, wheels:this.packages.map(data => data.length)};
    return new Promise((resolve, reject) => {
      const child = spawn(this.bin, containerArgs(name, this.program), {...this.options, stdio:['pipe','pipe','ignore']});
      let stopped, total = 0, accepted = false, handshake = Buffer.alloc(0);
      const chunks = [];
      const stop = reason => {
        if (stopped) return;
        stopped = reason instanceof TaskError ? reason : new TaskError(reason);
        child.stdin.destroy();
        child.kill('SIGKILL');
      };
      const abort = () => stop('任务已中断。');
      signal?.addEventListener('abort', abort, {once:true});
      const timer = setTimeout(() => stop(accepted ? '任务运行超时，已中断。' : new IsolationError(offline)), 60000);
      child.once('error', () => stop(accepted ? offline : new IsolationError(offline)));
      child.stdin.on('error', () => {});
      child.stdout.on('data', chunk => {
        if (stopped) return;
        if (!accepted) {
          handshake = Buffer.concat([handshake,chunk]);
          if (handshake.length > 4096) return stop(new IsolationError(offline));
          const end = handshake.indexOf(10);
          if (end < 0) return;
          let info;
          try { info = JSON.parse(handshake.subarray(0,end).toString('utf8')); } catch {}
          if (end !== handshake.length - 1 || !isolated(info)) {
            return stop(new IsolationError('容器未通过隔离检查，已暂停执行。'));
          }
          accepted = true;
          child.stdin.write(JSON.stringify(metadata) + '\n');
          for (const wheel of this.packages) child.stdin.write(wheel);
          child.stdin.end(bytes);
          return;
        }
        total += chunk.length;
        if (total > 12 * 1024 * 1024) stop('输出过大，请拆分文件。');
        else chunks.push(chunk);
      });
      child.once('close', async code => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (!accepted && !stopped) stopped = new IsolationError(offline);
        if (stopped instanceof IsolationError) this.status = {ready:false,message:stopped.message};
        if (stopped || code !== 0) {
          // Killing the CLI alone would leave an orphan if the container already started.
          await exec(this.bin, ['rm','--force',name], {...this.options,timeout:5000}).catch(() => {});
          return reject(stopped ?? new TaskError('离线工具未能完成任务，请检查文件大小及容器状态。'));
        }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(new TaskError('容器返回的数据无效。')); }
      });
    });
  }
}
