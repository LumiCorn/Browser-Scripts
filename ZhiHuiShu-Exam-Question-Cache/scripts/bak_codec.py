"""AES-128-CBC 加解密（.bak 格式），纯标准库实现。

.bak 格式：base64( AES-128-CBC( JSON.stringify([题目...]) ) )，PKCS7 填充。
key = "asdgdfghfghfghfg"[:16]   iv = "1234567890123456"[:16]
"""
import base64

KEY = b"asdgdfghfghfghfg"[:16]
IV = b"1234567890123456"[:16]

_SBOX = None
_INV = None


def _init():
    global _SBOX, _INV
    if _SBOX is not None:
        return
    sbox = [0] * 256
    p = q = 1
    while True:
        p = (p ^ ((p << 1) & 0xFF) ^ (0x1B if p & 0x80 else 0)) & 0xFF
        q ^= (q << 1) & 0xFF
        q ^= (q << 2) & 0xFF
        q ^= (q << 4) & 0xFF
        if q & 0x80:
            q ^= 0x09
        x = (q ^ (((q << 1) | (q >> 7)) & 0xFF) ^ (((q << 2) | (q >> 6)) & 0xFF)
             ^ (((q << 3) | (q >> 5)) & 0xFF) ^ (((q << 4) | (q >> 4)) & 0xFF))
        sbox[p] = (x ^ 0x63) & 0xFF
        if p == 1:
            break
    sbox[0] = 0x63
    _SBOX = sbox
    inv = [0] * 256
    for i, v in enumerate(sbox):
        inv[v] = i
    _INV = inv


def _xtime(a):
    a <<= 1
    return (a ^ 0x1B) & 0xFF if a & 0x100 else a


def _mul(a, b):
    _init()
    r = 0
    for _ in range(8):
        if b & 1:
            r ^= a
        b >>= 1
        a = _xtime(a)
    return r


def _expand(key):
    _init()
    nk, nr = 4, 10
    w = [list(key[4 * i:4 * i + 4]) for i in range(nk)]
    rcon = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1B, 0x36]
    for i in range(nk, 4 * (nr + 1)):
        t = list(w[i - 1])
        if i % nk == 0:
            t = t[1:] + t[:1]
            t = [_SBOX[b] for b in t]
            t[0] ^= rcon[i // nk - 1]
        w.append([w[i - nk][j] ^ t[j] for j in range(4)])
    return w, nr


def _enc_block(block, w, nr):
    _init()
    s = [list(block[4 * c:4 * c + 4]) for c in range(4)]

    def ark(r):
        for c in range(4):
            for k in range(4):
                s[c][k] ^= w[r * 4 + c][k]

    ark(0)
    for r in range(1, nr + 1):
        for c in range(4):
            for k in range(4):
                s[c][k] = _SBOX[s[c][k]]
        n = [[0] * 4 for _ in range(4)]
        for c in range(4):
            for k in range(4):
                n[c][k] = s[(c + k) % 4][k]
        s = n
        if r != nr:
            s = [[_mul(a[0], 2) ^ _mul(a[1], 3) ^ a[2] ^ a[3],
                  a[0] ^ _mul(a[1], 2) ^ _mul(a[2], 3) ^ a[3],
                  a[0] ^ a[1] ^ _mul(a[2], 2) ^ _mul(a[3], 3),
                  _mul(a[0], 3) ^ a[1] ^ a[2] ^ _mul(a[3], 2)] for a in s]
        ark(r)
    out = []
    for c in range(4):
        out.extend(s[c])
    return out


def _dec_block(block, w, nr):
    _init()
    s = [list(block[4 * c:4 * c + 4]) for c in range(4)]

    def ark(r):
        for c in range(4):
            for k in range(4):
                s[c][k] ^= w[r * 4 + c][k]

    ark(nr)
    for r in range(nr - 1, -1, -1):
        n = [[0] * 4 for _ in range(4)]
        for c in range(4):
            for k in range(4):
                n[(c + k) % 4][k] = s[c][k]
        s = [[_INV[b] for b in col] for col in n]
        ark(r)
        if r != 0:
            s = [[_mul(a[0], 14) ^ _mul(a[1], 11) ^ _mul(a[2], 13) ^ _mul(a[3], 9),
                  _mul(a[0], 9) ^ _mul(a[1], 14) ^ _mul(a[2], 11) ^ _mul(a[3], 13),
                  _mul(a[0], 13) ^ _mul(a[1], 9) ^ _mul(a[2], 14) ^ _mul(a[3], 11),
                  _mul(a[0], 11) ^ _mul(a[1], 13) ^ _mul(a[2], 9) ^ _mul(a[3], 14)] for a in s]
    out = []
    for c in range(4):
        out.extend(s[c])
    return out


def cbc_encrypt(plain_bytes):
    w, nr = _expand(KEY)
    data = bytearray(plain_bytes)
    pad = 16 - (len(data) % 16)
    data.extend([pad] * pad)
    out = bytearray()
    prev = list(IV)
    for i in range(0, len(data), 16):
        blk = [data[i + k] ^ prev[k] for k in range(16)]
        enc = _enc_block(blk, w, nr)
        out.extend(enc)
        prev = enc
    return bytes(out)


def cbc_decrypt(cipher_bytes):
    w, nr = _expand(KEY)
    out = bytearray()
    prev = list(IV)
    for i in range(0, len(cipher_bytes), 16):
        blk = list(cipher_bytes[i:i + 16])
        dec = _dec_block(blk, w, nr)
        out.extend([dec[k] ^ prev[k] for k in range(16)])
        prev = blk
    if out:
        pad = out[-1]
        if 1 <= pad <= 16:
            out = out[:-pad]
    return bytes(out)


def load_bak(path):
    """读 .bak -> list[dict]"""
    import json
    raw = open(path, "r", encoding="utf-8", errors="replace").read().strip()
    if not raw:
        return []
    return json.loads(cbc_decrypt(base64.b64decode(raw)).decode("utf-8"))


def save_bak(path, items):
    """list[dict] -> .bak（先写临时文件再替换）"""
    import json
    import os
    plain = json.dumps(items, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    text = base64.b64encode(cbc_encrypt(plain)).decode("ascii")
    tmp = str(path) + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="") as f:
        f.write(text)
    os.replace(tmp, path)
    return len(text)
