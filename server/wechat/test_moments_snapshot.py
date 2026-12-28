"""Synthetic authenticated page fixtures; no personal keys/databases or Crypto dependency."""
import hashlib
import hmac
import struct
import unittest
from momentsSnapshot import materialize, PAGE

KEY = bytes(range(32))
SALT = bytes(range(16))
GENERATION = b'fakewal1'

def page(number, marker=b'A'):
    p = bytearray(marker * PAGE)
    if number == 1:
        p[:16] = SALT
    mac = hashlib.pbkdf2_hmac('sha512', KEY, bytes(x ^ 0x3a for x in SALT), 2, dklen=32)
    start = 16 if number == 1 else 0
    p[-64:] = hmac.new(mac, p[start:PAGE-64]+struct.pack('<I', number), hashlib.sha512).digest()
    return bytes(p)

def wal(frames):
    header = bytearray(32)
    struct.pack_into('>I', header, 0, 0x377f0682)
    struct.pack_into('>I', header, 8, PAGE)
    header[16:24] = GENERATION
    return bytes(header)+b''.join(struct.pack('>II', n, commit)+gen+b'\0'*8+data for n, commit, gen, data in frames)

def decrypt(key, data, n):
    return data

class SnapshotTests(unittest.TestCase):
    def test_main_only(self):
        data, info = materialize(page(1), b'', KEY, decrypt)
        self.assertEqual(len(data), PAGE)
        self.assertEqual(data[18:20], b'\1\1')
        self.assertEqual(info['committedFrames'], 0)

    def test_only_last_commit_not_tail(self):
        w = wal([(2, 2, GENERATION, page(2, b'B')), (2, 0, GENERATION, page(2, b'C'))])
        data, info = materialize(page(1), w, KEY, decrypt)
        self.assertEqual(data[PAGE:], page(2, b'B'))
        self.assertEqual(info, {'walFrames': 2, 'committedFrames': 1})

    def test_no_commit_keeps_main(self):
        data, _ = materialize(page(1), wal([(1, 0, GENERATION, page(1, b'B'))]), KEY, decrypt)
        self.assertEqual(data[30], ord('A'))

    def test_stale_generation_ignored(self):
        data, info = materialize(page(1), wal([(2, 2, b'oldwal11', page(2))]), KEY, decrypt)
        self.assertEqual(len(data), PAGE)
        self.assertEqual(info['walFrames'], 0)

    def test_page_auth_failure(self):
        broken = bytearray(page(2)); broken[20] ^= 1
        with self.assertRaisesRegex(ValueError, 'PAGE_AUTH_FAILED'):
            materialize(page(1), wal([(2, 2, GENERATION, bytes(broken))]), KEY, decrypt)

    def test_bad_key(self):
        with self.assertRaisesRegex(ValueError, 'PAGE_AUTH_FAILED'):
            materialize(page(1), b'', b'X'*32, decrypt)

    def test_bad_header(self):
        with self.assertRaisesRegex(ValueError, 'INVALID_WAL'):
            materialize(page(1), b'bad', KEY, decrypt)

    def test_unfinished_frame_not_applied(self):
        w = wal([(2, 2, GENERATION, page(2))])
        data, _ = materialize(page(1), w[:-1], KEY, decrypt)
        self.assertEqual(len(data), PAGE)

    def test_commit_truncates_database(self):
        data, _ = materialize(page(1)+page(2), wal([(1, 1, GENERATION, page(1, b'B'))]), KEY, decrypt)
        self.assertEqual(len(data), PAGE)
        self.assertEqual(data[30], ord('B'))

if __name__ == '__main__':
    unittest.main()
