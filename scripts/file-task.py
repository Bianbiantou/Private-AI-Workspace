"""Runs inside an ephemeral, offline container. Standard input is the only ingress."""
from base64 import b64encode
from decimal import Decimal, InvalidOperation, localcontext
from hashlib import sha256
from io import BytesIO, StringIO
from pathlib import Path
import csv
import json
import logging
import os
import re
import resource
import signal
import socket
import sys
import zipfile

MAX_OUTPUT = 8 * 1024 * 1024
ROW_LIMIT, COL_LIMIT, CELL_LIMIT = 50000, 128, 500000


class InvalidInput(Exception):
    pass


def require(ok, message):
    if not ok:
        raise InvalidInput(message)


def output(name, data):
    require(0 < len(data) <= MAX_OUTPUT, '结果为空或超过 8 MB，请拆分文件。')
    return {'name': name, 'base64': b64encode(data).decode('ascii')}


def safe_zip(data):
    with zipfile.ZipFile(BytesIO(data)) as archive:
        files = archive.infolist()
        require(len(files) <= 1200 and sum(f.file_size for f in files) <= 64 * 1024 * 1024,
                'Office 文件解压后过大或包含过多项目。')
        require(not any(f.flag_bits & 1 for f in files), '请先解除文件加密。')


def decode_text(data):
    for codec in ('utf-8-sig', 'gb18030'):
        try:
            text = data.decode(codec)
            require('\0' not in text, '文本含空字符，请另存为 UTF-8。')
            return text
        except UnicodeDecodeError:
            continue
    raise InvalidInput('无法读取文件编码，请另存为 UTF-8。')


def read_rows(data, ext):
    if ext == 'xlsx':
        safe_zip(data)
        from openpyxl import load_workbook
        book = load_workbook(BytesIO(data), read_only=True, data_only=True, keep_links=False)
        try:
            require(book.worksheets, '工作簿中没有工作表。')
            sheet = book.worksheets[0]
            require((sheet.max_column or 0) <= COL_LIMIT and (sheet.max_row or 0) <= ROW_LIMIT + 1,
                    '工作表较大，请缩小使用区域。')
            for row in sheet.values:
                yield ['' if cell is None else str(cell) for cell in row]
        finally:
            book.close()
    else:
        text = decode_text(data)
        separator = '\t' if ext == 'tsv' else ','
        yield from csv.reader(StringIO(text, newline=''), delimiter=separator, strict=True)


def table(data, ext):
    cells = 0
    for index, row in enumerate(read_rows(data, ext)):
        cells += len(row)
        require(index <= ROW_LIMIT and len(row) <= COL_LIMIT and cells <= CELL_LIMIT,
                '表格过大。最多 5 万行、128 列，合计 50 万个单元格。')
        require(all(len(cell) <= 32767 for cell in row), '单元格文字超过 32767 个字符。')
        yield row


def number(value):
    value = value.strip()
    if len(value) > 64 or not re.fullmatch(r'[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[Ee][+-]?[0-9]{1,2})?', value):
        return None
    try:
        return Decimal(value)
    except InvalidOperation:
        return None


def text_number(value):
    if value is None:
        return ''
    text = format(value, 'f')
    return text.rstrip('0').rstrip('.') if '.' in text else text


def csv_bytes(rows):
    buffer = StringIO(newline='')
    writer = csv.writer(buffer, quoting=csv.QUOTE_ALL)
    for row in rows:
        # Plain text that could be interpreted as a spreadsheet formula is escaped.
        clean = []
        for cell in row:
            risk = cell.lstrip('\ufeff \t\v\f\r\n').startswith(('=', '+', '-', '@', '＝', '＋', '－', '＠'))
            clean.append("'" + cell if risk and number(cell) is None else cell)
        writer.writerow(clean)
        require(buffer.tell() <= MAX_OUTPUT, '转换后的 CSV 超过 8 MB，请拆分表格。')
    return buffer.getvalue().encode('utf-8-sig')


def xlsx_bytes(rows):
    from openpyxl import Workbook
    from openpyxl.cell import WriteOnlyCell
    from openpyxl.styles import Font, PatternFill
    book = Workbook(write_only=True)
    sheet = book.create_sheet('数据')
    sheet.freeze_panes = 'A2'
    for index, row in enumerate(rows):
        cells = []
        for text in row:
            cell = WriteOnlyCell(sheet, value=text)
            # Preserve leading zeroes and do not promote input to executable formulas.
            cell.data_type = 's'
            if index == 0:
                cell.font = Font(bold=True, color='FFFFFF')
                cell.fill = PatternFill('solid', fgColor='176757')
            cells.append(cell)
        sheet.append(cells)
    buf = BytesIO()
    book.save(buf)
    return buf.getvalue()


def summarize(data, ext):
    rows = table(data, ext)
    header = next(rows, [])
    require(header, '首行需要列名。')
    stats = [[0, 0, Decimal(0), None, None] for _ in header]
    count = 0
    with localcontext() as ctx:
        ctx.prec = 300
        for row in rows:
            if not row or all(not cell.strip() for cell in row):
                continue
            require(len(row) <= len(header), '数据列数多于首行列名，请检查分隔符和表头。')
            count += 1
            for index, cell in enumerate(row):
                if not cell.strip():
                    continue
                s = stats[index]
                s[0] += 1
                value = number(cell)
                if value is not None:
                    s[1] += 1
                    s[2] += value
                    s[3] = value if s[3] is None else min(s[3], value)
                    s[4] = value if s[4] is None else max(s[4], value)
    require(count, '表格中没有可汇总的数据行。')
    result = [['列名', '非空', '空白', '数字', '合计', '平均值', '最小值', '最大值']]
    for index, (nonempty, n, total, low, high) in enumerate(stats):
        label = header[index].strip() or f'第 {index+1} 列'
        result.append([label, str(nonempty), str(count - nonempty), str(n),
                       text_number(total if n else None), text_number(total / n if n else None),
                       text_number(low), text_number(high)])
    return {'summary': f'{count:,} 行数据 · {len(header)} 列 · {sum(bool(s[1]) for s in stats)} 列含数字',
            'preview': [[v[:80] for v in row] for row in result[:13]],
            'files': [output('summary.csv', csv_bytes(result))]}


def convert(data, ext):
    count = 0

    def rows():
        nonlocal count
        for row in table(data, ext):
            count += 1
            yield row
        require(count, '表格为空。')

    if ext == 'xlsx':
        result = output('converted.csv', csv_bytes(rows()))
    else:
        result = output('converted.xlsx', xlsx_bytes(rows()))
    return {'summary': f'已转换 {count:,} 行，含首行。', 'files': [result]}


def extract(data, ext):
    if ext == 'pdf':
        from pypdf import PdfReader
        pdf = PdfReader(BytesIO(data))
        require(not pdf.is_encrypted, '请先解除 PDF 加密。')
        require(len(pdf.pages) <= 300, '单次最多提取 300 页。')
        pieces, size = [], 0
        for page in pdf.pages:
            piece = (page.extract_text() or '').strip()
            size += len(piece)
            require(size <= MAX_OUTPUT, '提取结果过大，请拆分 PDF。')
            pieces.append(piece)
        text = '\n\n'.join(pieces).strip()
    else:
        safe_zip(data)
        from defusedxml import ElementTree
        with zipfile.ZipFile(BytesIO(data)) as doc:
            document = ElementTree.fromstring(doc.read('word/document.xml'))
        w = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
        pieces = []
        for paragraph in document.iter(w + 'p'):
            content = ''.join(node.text or '' if node.tag == w + 't' else
                              '\t' if node.tag == w + 'tab' else '\n' if node.tag == w + 'br' else ''
                              for node in paragraph.iter())
            pieces.append(content.strip())
        text = '\n'.join(pieces).strip()
    require(text, '没有提取到可读文字，扫描件需要先做 OCR。')
    return {'summary': f'已提取 {len(text):,} 个字符', 'text': text[:600],
            'files': [output('content.txt', text.encode('utf-8'))]}


def isolation():
    status = dict(line.split(':', 1) for line in Path('/proc/self/status').read_text().splitlines() if ':' in line)
    mounts = [row.split() for row in Path('/proc/self/mounts').read_text().splitlines()]
    tmp = next((row for row in mounts if row[1] == '/tmp' and row[2] == 'tmpfs'), None)
    flags = set(tmp[3].split(',')) if tmp else set()
    size = os.statvfs('/tmp')
    return {'uid': os.getuid(), 'gid': os.getgid(), 'groups': os.getgroups(),
            'net': [name for _, name in socket.if_nameindex()],
            'caps': int(status['CapEff'], 16), 'seccomp': int(status['Seccomp']), 'noNewPrivileges': int(status['NoNewPrivs']),
            'rootReadonly': bool(os.statvfs('/').f_flag & os.ST_RDONLY),
            'temporary': {'noexec', 'nosuid', 'nodev', 'rw'} <= flags and size.f_frsize * size.f_blocks <= 96 * 1024 * 1024,
            'nofile': resource.getrlimit(resource.RLIMIT_NOFILE),
            'limits': [Path('/sys/fs/cgroup', name).read_text().strip()
                       for name in ('cpu.max', 'memory.max', 'memory.swap.max', 'pids.max')]}


def main():
    signal.alarm(55)
    logging.disable(logging.CRITICAL)
    # The host sends neither the task nor its file before it accepts these measurements.
    print(json.dumps(isolation()), flush=True)
    stream = sys.stdin.buffer
    request = json.loads(stream.readline(4096))
    for index, length in enumerate(request['wheels']):
        wheel = Path('/tmp', f'dependency-{index}.whl')
        wheel.write_bytes(stream.read(length))
        sys.path.insert(0, str(wheel))
    kind, ext = request['kind'], request['ext']
    if kind == 'probe':
        import defusedxml
        import openpyxl
        import pypdf
        return {'loaded': True}
    data = stream.read(16 * 1024 * 1024 + 1)
    require(0 < len(data) <= 16 * 1024 * 1024, '请上传 1 字节至 16 MB 的文件。')
    if kind == 'checksum':
        code = sha256(data).hexdigest()
        return {'summary': f'{len(data):,} 字节 · SHA-256', 'text': code,
                'files': [output('checksum.txt', (code + '\n').encode())]}
    if kind == 'summary':
        return summarize(data, ext)
    if kind == 'convert':
        return convert(data, ext)
    if kind == 'extract':
        return extract(data, ext)
    raise InvalidInput('未知任务。')


try:
    print(json.dumps(main(), ensure_ascii=True))
except InvalidInput as error:
    print(json.dumps({'error': str(error)}))
except Exception:
    print(json.dumps({'error': '无法读取文件，请检查格式、加密状态及文件完整性。'}))
