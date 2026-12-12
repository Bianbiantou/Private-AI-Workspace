import {DockerRunner, TaskError} from '../sandbox.mjs';
import {strict as assert} from 'node:assert';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {crc32} from 'node:zlib';
import {setTimeout as delay} from 'node:timers/promises';

// Small known-good fixtures. Never forward a real user's file or credentials.
function wordFixture() {
  const name = Buffer.from('word/document.xml');
  const data = Buffer.from('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:body><w:p><w:r><w:t>测试正文</w:t></w:r></w:p></w:body></w:document>');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc32(data), 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4);
  local.copy(central, 6, 4);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + data.length, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}
function pdfFixture() {
  const contents = 'BT /F1 12 Tf 48 48 Td (PAW Sample) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + contents.length + ' >>\nstream\n' + contents + '\nendstream'
  ];
  let pdf = '%PDF-1.4\n', xref = 'xref\n0 6\n0000000000 65535 f \n';
  for (const [index, object] of objects.entries()) {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  return Buffer.from(pdf + xref + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n');
}

const runner = new DockerRunner();
const status = await runner.check();
assert.ok(status.ready, status.message);
console.log('Rootless Docker, seccomp, read-only root, UID, capabilities, network and cgroup limits OK');
const run = (kind, ext, bytes, signal) => runner.run({kind, ext, bytes, signal});
const sample = readFileSync(new URL('../examples/PAW-sample.csv',import.meta.url));
const sampleSummary = await run('summary','csv',sample);
assert.deepEqual(sampleSummary.preview[2],['金额','2','0','2','23','11.5','6','17']);
assert.match(sampleSummary.bytes.toString('utf8'),/"金额","2","0","2","23","11\.5","6","17"/);
console.log('示例表格预览和下载内容核对通过，金额合计 23，平均值 11.5。');
const values = Buffer.from('label,amount\n001,6\n002,17\n=SUM(A1),0.50\n');
const summary = await run('summary','csv',values);
assert.equal(summary.preview[2][4], '23.5');
const book = await run('convert','csv',values);
const csv = await run('convert','xlsx',book.bytes);
assert.match(csv.bytes.toString(), /"001","6"/);
assert.match(csv.bytes.toString(), /"'=SUM\(A1\)","0.50"/);
assert.equal((await run('checksum', '', values)).text, createHash('sha256').update(values).digest('hex'));
console.log('CSV summary, XLSX conversion, formula escaping and SHA-256 OK');
assert.equal((await run('extract','docx',wordFixture())).text, '测试正文');
assert.equal((await run('extract','pdf',pdfFixture())).text, 'PAW Sample');
await assert.rejects(run('extract','pdf',Buffer.from('invalid')), TaskError);
console.log('DOCX, PDF and invalid data handling OK');
const control = new AbortController();
const task = run('convert','csv',Buffer.from('a,b\n' + '012345,012345\n'.repeat(40000)), control.signal);
const stopped = assert.rejects(task, /中断/);
await delay(1200);
control.abort();
await stopped;
console.log('Container interruption OK');
