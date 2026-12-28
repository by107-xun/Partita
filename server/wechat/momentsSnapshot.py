"""SNS-only consistent snapshot. Cached keys only; never scan or write WeChat.

Uses the configured decoder's AES page routine. WAL is restricted to the current
salt generation, authenticated pages and the last complete commit. The encrypted
WAL's rolling checksum is not asserted: WCDB's encryption layer may transform
pages after SQLite computed it. Every applied page is instead HMAC authenticated.
"""
import hashlib
import hmac
import json
import os
from pathlib import Path
import sqlite3
import struct
import sys

PAGE = 4096

def materialize(main, wal, key, decrypt_page):
    if not main or len(main) % PAGE or len(key) != 32:
        raise ValueError('INVALID_MAIN')
    salt = main[:16]
    mac = hashlib.pbkdf2_hmac('sha512', key, bytes(x ^ 0x3a for x in salt), 2, dklen=32)

    def verify(page, pgno):
        start = 16 if pgno == 1 else 0
        if len(page) != PAGE or not hmac.compare_digest(
                hmac.new(mac, page[start:PAGE-64] + struct.pack('<I', pgno), hashlib.sha512).digest(), page[-64:]):
            raise ValueError('PAGE_AUTH_FAILED')

    data = bytearray()
    for offset in range(0, len(main), PAGE):
        n = offset // PAGE + 1
        page = main[offset:offset+PAGE]
        verify(page, n)
        data.extend(decrypt_page(key, page, n))
    frames, committed, db_pages = [], 0, None
    if wal:
        if len(wal) < 32 or struct.unpack('>I', wal[:4])[0] not in (0x377f0682, 0x377f0683):
            raise ValueError('INVALID_WAL')
        if struct.unpack('>I', wal[8:12])[0] != PAGE:
            raise ValueError('WAL_PAGE_SIZE')
        generation = wal[16:24]
        for offset in range(32, len(wal)-24-PAGE+1, 24+PAGE):
            header = wal[offset:offset+24]
            if header[8:16] != generation:
                break
            n, size = struct.unpack('>II', header[:8])
            if not 0 < n <= 1_000_000 or size > 1_000_000:
                raise ValueError('WAL_PAGE_NUMBER')
            page = wal[offset+24:offset+24+PAGE]
            verify(page, n)
            frames.append((n, page))
            if size:
                committed, db_pages = len(frames), size
        for n, page in frames[:committed]:
            end = n * PAGE
            if end > len(data):
                data.extend(b'\0' * (end-len(data)))
            data[(n-1)*PAGE:end] = decrypt_page(key, page, n)
        if db_pages is not None:
            data = data[:db_pages*PAGE]
    data[18:20] = b'\x01\x01'
    return data, {'walFrames': len(frames), 'committedFrames': committed}

def snapshot(tool, out):
    cfg = json.loads((tool/'.wechat_exp_config.json').read_text('utf-8-sig'))
    source = Path(cfg.get('_db_dir') or '')/'sns/sns.db'
    if not source.is_file():
        raise ValueError('NO_SNS')
    walfile = source.with_name(source.name+'-wal')
    main, wal = None, None
    for _ in range(3):
        main = source.read_bytes()
        wal = walfile.read_bytes() if walfile.exists() else b''
        if main == source.read_bytes() and wal == (walfile.read_bytes() if walfile.exists() else b''):
            break
    else:
        raise ValueError('SOURCE_BUSY')
    keyhex = cfg.get('db_keys_by_salt', {}).get(main[:16].hex())
    if not keyhex:
        keyhex = next((v for name, v in cfg.get('db_keys', {}).items() if name.replace('\\', '/').lower() == 'sns/sns.db'), None)
    if not keyhex:
        raise ValueError('NO_KEY')
    sys.path.insert(0, str(tool/'src'))
    from engine.decrypt import decrypt_page
    data, info = materialize(main, wal, bytes.fromhex(keyhex), decrypt_page)
    if main != source.read_bytes() or wal != (walfile.read_bytes() if walfile.exists() else b''):
        raise ValueError('SOURCE_BUSY')
    con = sqlite3.connect(':memory:')
    con.deserialize(data)
    con.execute('PRAGMA query_only=ON')
    if con.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
        raise ValueError('QUICK_CHECK_FAILED')
    con.close()
    with out.open('xb') as f:
        f.write(data)
    return {'ok': True, **info, 'account': hashlib.sha256(str(source.parent.parent).encode()).hexdigest()[:24]}

if __name__ == '__main__':
    try:
        result = snapshot(Path(sys.argv[1]), Path(sys.argv[2]))
    except Exception as e:
        codes = {'INVALID_MAIN', 'PAGE_AUTH_FAILED', 'INVALID_WAL', 'WAL_PAGE_SIZE', 'WAL_PAGE_NUMBER',
                 'NO_SNS', 'SOURCE_BUSY', 'NO_KEY', 'QUICK_CHECK_FAILED'}
        result = {'ok': False, 'error': str(e) if isinstance(e, ValueError) and str(e) in codes else type(e).__name__}
    print(json.dumps(result))
    sys.exit(0 if result['ok'] else 1)
