"""Meshy-GLB fürs Spiel verkleinern.

Behält Netz (Lage, Normale, Bildkoordinaten, ggf. Knochen und Gewichte), Skelett und die gewünschten
Bewegungen. Wirft Tangenten, Normal- und Metall-Texturen weg und speichert das Farbbild als kleines JPG
in der GLB-Datei. Konstante Bewegungsspuren (gleich der Ruhelage) fallen weg.

Aufruf: python3 -I glbtool.py EIN.glb AUS.glb BILDGROESSE [meshyname=spielname[@von-bis] ...]
  @von-bis schneidet eine Bewegung zu (Sekunden), z. B. Charged_Axe_Chop=hit@3.4-4.9
"""
import io
import json
import struct
import sys

import numpy as np
from PIL import Image

CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}


def lies(path):
    d = open(path, 'rb').read()
    jl = struct.unpack('<I', d[12:16])[0]
    j = json.loads(d[20:20 + jl])
    o = 20 + jl
    bl = struct.unpack('<I', d[o:o + 4])[0]
    return j, d[o + 8:o + 8 + bl]


def accessor(j, b, i):
    a = j['accessors'][i]
    v = j['bufferViews'][a['bufferView']]
    n, c, t = a['count'], NC[a['type']], CT[a['componentType']]
    off = v.get('byteOffset', 0) + a.get('byteOffset', 0)
    stride = v.get('byteStride', 0)
    isz = np.dtype(t).itemsize * c
    if stride and stride != isz:
        raw = np.frombuffer(b, np.uint8, count=stride * (n - 1) + isz, offset=off)
        arr = np.stack([np.frombuffer(raw[k * stride:k * stride + isz].tobytes(), t) for k in range(n)])
    else:
        arr = np.frombuffer(b, t, count=n * c, offset=off).reshape(n, c) if c > 1 else np.frombuffer(b, t, count=n, offset=off)
    if a.get('normalized') and t != np.float32:
        arr = arr.astype(np.float32) / np.iinfo(t).max
    return arr.copy()


class Bau:
    def __init__(self):
        self.buf = bytearray()
        self.views = []
        self.accs = []

    def view(self, data, target=None):
        while len(self.buf) % 4:
            self.buf.append(0)
        v = {'buffer': 0, 'byteOffset': len(self.buf), 'byteLength': len(data)}
        if target:
            v['target'] = target
        self.buf += data
        self.views.append(v)
        return len(self.views) - 1

    def acc(self, arr, typ, target=None, minmax=False, normalized=False):
        arr = np.ascontiguousarray(arr)
        ct = {np.float32: 5126, np.uint16: 5123, np.uint32: 5125, np.uint8: 5121, np.int16: 5122}[arr.dtype.type]
        a = {'bufferView': self.view(arr.tobytes(), target), 'componentType': ct, 'count': int(arr.shape[0]), 'type': typ}
        if normalized:
            a['normalized'] = True
        if minmax:
            a['min'] = arr.min(axis=0).tolist() if arr.ndim > 1 else [float(arr.min())]
            a['max'] = arr.max(axis=0).tolist() if arr.ndim > 1 else [float(arr.max())]
        self.accs.append(a)
        return len(self.accs) - 1


def main():
    src, dst, size = sys.argv[1], sys.argv[2], int(sys.argv[3])
    keep, cut = {}, {}
    for x in sys.argv[4:]:
        k, v = x.split('=', 1)
        if '@' in v:
            v, r = v.split('@', 1)
            cut[k] = tuple(float(z) for z in r.split('-'))
        keep[k] = v
    j, b = lies(src)
    B = Bau()
    prim = j['meshes'][0]['primitives'][0]
    at = prim['attributes']
    pos = accessor(j, b, at['POSITION']).astype(np.float32)
    nor = accessor(j, b, at['NORMAL']).astype(np.float32)
    uv = accessor(j, b, at['TEXCOORD_0']).astype(np.float32)
    idx = accessor(j, b, prim['indices'])
    idx = idx.astype(np.uint16 if pos.shape[0] < 65536 else np.uint32)
    attrs = {
        'POSITION': B.acc(pos, 'VEC3', 34962, minmax=True),
        'NORMAL': B.acc(nor / np.maximum(np.linalg.norm(nor, axis=1, keepdims=True), 1e-6), 'VEC3', 34962),
        'TEXCOORD_0': B.acc(uv, 'VEC2', 34962),
    }
    skinned = 'JOINTS_0' in at
    if skinned:
        jo = accessor(j, b, at['JOINTS_0']).astype(np.uint8)
        we = accessor(j, b, at['WEIGHTS_0']).astype(np.float32)
        we = we / np.maximum(we.sum(1, keepdims=True), 1e-6)
        w8 = (we * 255).round().astype(np.int32)
        w8[:, 0] += 255 - w8.sum(1)          # Summe genau 255
        jo[w8 <= 0] = 0
        attrs['JOINTS_0'] = B.acc(jo, 'VEC4', 34962)
        attrs['WEIGHTS_0'] = B.acc(np.clip(w8, 0, 255).astype(np.uint8), 'VEC4', 34962, normalized=True)
    ind = B.acc(idx, 'SCALAR', 34963)

    # Farbbild verkleinern – oder, wenn Meshy keines geliefert hat (z. B. Credits leer), Eckenfarben setzen:
    # nach oben zeigende Flächen moosgrün, der Rest rindenbraun, leicht gesprenkelt
    mat0 = j['materials'][prim.get('material', 0)]
    if 'baseColorTexture' not in mat0.get('pbrMetallicRoughness', {}):
        rng = np.random.default_rng(7)
        nn = nor / np.maximum(np.linalg.norm(nor, axis=1, keepdims=True), 1e-6)
        moos = np.clip((nn[:, 1] - .25) / .5, 0, 1)[:, None]
        rinde = np.array([92, 64, 40]) * (.8 + .4 * rng.random((len(nn), 1)))
        gruen = np.array([78, 112, 44]) * (.85 + .3 * rng.random((len(nn), 1)))
        col = np.clip(rinde * (1 - moos) + gruen * moos, 0, 255).astype(np.uint8)
        col = np.concatenate([col, np.full((len(col), 1), 255, np.uint8)], 1)
        attrs['COLOR_0'] = B.acc(col, 'VEC4', 34962, normalized=True)
        mat_out = {'pbrMetallicRoughness': {'metallicFactor': 0, 'roughnessFactor': .9}, 'doubleSided': False}
        out = {'asset': {'version': '2.0', 'generator': 'eldoria-glbtool'}, 'scene': 0, 'scenes': j['scenes'], 'nodes': j['nodes'],
               'meshes': [{'primitives': [{'attributes': attrs, 'indices': ind, 'material': 0}]}], 'materials': [mat_out]}
        return schreibe(out, B, dst, pos, idx)
    ti = mat0['pbrMetallicRoughness']['baseColorTexture']['index']
    im = j['images'][j['textures'][ti]['source']]
    v = j['bufferViews'][im['bufferView']]
    img = Image.open(io.BytesIO(b[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']])).convert('RGB')
    img = img.resize((size, size), Image.LANCZOS)
    jb = io.BytesIO()
    img.save(jb, 'JPEG', quality=86)
    iv = B.view(jb.getvalue())

    out = {
        'asset': {'version': '2.0', 'generator': 'eldoria-glbtool'},
        'scene': 0,
        'scenes': j['scenes'],
        'nodes': j['nodes'],
        'meshes': [{'primitives': [{'attributes': attrs, 'indices': ind, 'material': 0}]}],
        'materials': [{'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}, 'metallicFactor': 0, 'roughnessFactor': .9}, 'doubleSided': False}],
        'textures': [{'source': 0, 'sampler': 0}],
        'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}],
        'images': [{'bufferView': iv, 'mimeType': 'image/jpeg'}],
    }
    if skinned:
        sk = j['skins'][0]
        ibm = accessor(j, b, sk['inverseBindMatrices']).astype(np.float32)
        out['skins'] = [{'joints': sk['joints'], 'inverseBindMatrices': B.acc(ibm, 'MAT4'), **({'skeleton': sk['skeleton']} if 'skeleton' in sk else {})}]
        anims = []
        for a in j.get('animations', []):
            if a['name'] not in keep:
                continue
            ch2, sa2 = [], []
            for c in a['channels']:
                s = a['samplers'][c['sampler']]
                t = accessor(j, b, s['input']).astype(np.float32)
                val = accessor(j, b, s['output']).astype(np.float32)
                if a['name'] in cut:
                    t0, t1 = cut[a['name']]
                    m = (t >= t0 - 1e-4) & (t <= t1 + 1e-4)
                    t, val = t[m] - t[m][0], val[m]
                node = j['nodes'][c['target']['node']]
                path = c['target']['path']
                rest = np.array(node.get(path, {'translation': [0, 0, 0], 'rotation': [0, 0, 0, 1], 'scale': [1, 1, 1]}[path]), np.float32)
                if np.abs(val - val[0]).max() < 1e-4 and np.abs(val[0] - rest).max() < 1e-4:
                    continue                        # Spur ändert nichts
                if path == 'scale' and np.abs(val - 1).max() < 1e-3:
                    continue
                sa2.append({'input': B.acc(t, 'SCALAR', minmax=True), 'output': B.acc(val, 'VEC4' if path == 'rotation' else 'VEC3'), 'interpolation': s.get('interpolation', 'LINEAR')})
                ch2.append({'sampler': len(sa2) - 1, 'target': c['target']})
            anims.append({'name': keep[a['name']], 'channels': ch2, 'samplers': sa2})
            print('Bewegung', a['name'], '->', keep[a['name']], len(ch2), 'Spuren')
        out['animations'] = anims
    schreibe(out, B, dst, pos, idx)


def schreibe(out, B, dst, pos, idx):
    out['bufferViews'] = B.views
    out['accessors'] = B.accs
    out['buffers'] = [{'byteLength': len(B.buf)}]
    js = json.dumps(out, separators=(',', ':')).encode()
    js += b' ' * ((4 - len(js) % 4) % 4)
    bb = bytes(B.buf) + b'\0' * ((4 - len(B.buf) % 4) % 4)
    total = 12 + 8 + len(js) + 8 + len(bb)
    with open(dst, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, total))
        f.write(struct.pack('<I', len(js)) + b'JSON' + js)
        f.write(struct.pack('<I', len(bb)) + b'BIN\0' + bb)
    print(dst, total, 'Bytes,', pos.shape[0], 'Ecken,', idx.shape[0] // 3, 'Dreiecke, Kasten', pos.min(0).round(3).tolist(), pos.max(0).round(3).tolist())


main()
