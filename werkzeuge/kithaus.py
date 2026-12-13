#!/usr/bin/env python3
"""Baut aus Teilen des Medieval Village MegaKit (Quaternius, CC0) ein begehbares Fachwerkhaus als eine GLB-Datei.

Aufruf:  python3 kithaus.py <ordner mit glTF-Teilen> <ordner mit Texturen> <ausgabe.glb>

Masse in Metern wie im Baukasten (Wandstück 2 m breit, 3,12 m hoch). Grundriss 8 m (x) × 10 m (z), Tür auf der Seite +x.
Jedes Netz heisst "<gruppe>|<material>", damit das Spiel Wände, Dach und Einrichtung getrennt ein- und ausblenden kann:
  dach            – Dach, Giebel und Kamin (verschwinden, wenn man drin steht)
  px, mx, pz, mz  – die vier Wände (+x mit Tür, −x, +z, −z; verschwinden zur Kamera hin, wenn man drin steht)
  ecke_<seiten>   – Eckpfosten (gehören zu zwei Wänden)
  boden, innen    – Holzboden und Einrichtung (immer sichtbar)
"""
import io, json, struct, sys
import numpy as np
import trimesh
from PIL import Image

TEILE, TEX, AUS = sys.argv[1], sys.argv[2], sys.argv[3]

# Material des Baukastens -> (Name im Spiel, Farbbild, Normalenbild)
MAT = {
    'MI_WoodTrim': ('holz', 'T_WoodTrim_BaseColor.png', 'T_WoodTrim_Normal.png'),
    'MI_WoodTrim_Wear': ('holz', 'T_WoodTrim_BaseColor.png', 'T_WoodTrim_Normal.png'),
    'MI_Plaster': ('putz', 'T_Plaster_BaseColor.png', 'T_Plaster_Normal.png'),
    'MI_RockTrim': ('stein', 'T_RockTrim_BaseColor.png', 'T_RockTrim_Normal.png'),
    'MI_Brick': ('ziegel', 'T_Brick_BaseColor.png', 'T_Brick_Normal.png'),
    'MI_UnevenBrick': ('bruch', 'T_UnevenBrick_BaseColor.png', 'T_UnevenBrick_Normal.png'),
    'MI_RoundTiles': ('dach', 'T_RoundTiles_BaseColor.png', 'T_RoundTiles_Normal.png'),
    'MI_WindowGlass': ('glas', None, None),
}

class Netz:
    """Ein Stück Netz: Ecken, Normalen, UV (wie in der Datei) und Dreiecke."""
    def __init__(s, v, n, uv, f): s.v, s.n, s.uv, s.f = v, n, uv, f
    def copy(s): return Netz(s.v.copy(), s.n.copy(), s.uv.copy(), s.f.copy())
    def apply_transform(s, T):
        s.v = (np.c_[s.v, np.ones(len(s.v))] @ T.T)[:, :3].astype(np.float32)
        n = s.n @ T[:3, :3].T; s.n = (n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)).astype(np.float32)

_CACHE = {}
def teil(name):
    """Liest ein glTF-Teil direkt (ohne Bilder zu laden): Liste von (Materialname, Netz)."""
    if name in _CACHE: return [(m, g.copy()) for m, g in _CACHE[name]]
    j = json.load(open(f'{TEILE}/{name}.gltf'))
    bins = [open(f"{TEILE}/{b['uri']}", 'rb').read() for b in j['buffers']]
    TA = {5126: np.float32, 5123: np.uint16, 5125: np.uint32, 5121: np.uint8}; NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}
    def acc(i):
        a = j['accessors'][i]; v = j['bufferViews'][a['bufferView']]; t = TA[a['componentType']]; nc = NC[a['type']]
        o = v.get('byteOffset', 0) + a.get('byteOffset', 0); st = v.get('byteStride', 0) or nc * np.dtype(t).itemsize
        raw = bins[v['buffer']]
        if st == nc * np.dtype(t).itemsize:
            arr = np.frombuffer(raw, t, a['count'] * nc, o)
        else:
            arr = np.stack([np.frombuffer(raw, t, nc, o + k * st) for k in range(a['count'])]).reshape(-1)
        return arr.reshape(a['count'], nc) if nc > 1 else arr
    out = []
    def knoten(i, M):
        nd = j['nodes'][i]
        L = np.eye(4)
        if 'matrix' in nd: L = np.array(nd['matrix'], float).reshape(4, 4).T
        else:
            if 'translation' in nd: L = L @ trimesh.transformations.translation_matrix(nd['translation'])
            if 'rotation' in nd: x, y, z, w = nd['rotation']; L = L @ trimesh.transformations.quaternion_matrix([w, x, y, z])
            if 'scale' in nd: L = L @ np.diag(list(nd['scale']) + [1])
        M = M @ L
        if 'mesh' in nd:
            for p in j['meshes'][nd['mesh']]['primitives']:
                at = p['attributes']; v = acc(at['POSITION']).astype(np.float32)
                g = Netz(v, acc(at['NORMAL']).astype(np.float32), acc(at['TEXCOORD_0']).astype(np.float32) if 'TEXCOORD_0' in at else np.zeros((len(v), 2), np.float32),
                         acc(p['indices']).astype(np.uint32).reshape(-1, 3))
                g.apply_transform(M); out.append((j['materials'][p['material']]['name'], g))
        for c in nd.get('children', []): knoten(c, M)
    for i in j['scenes'][j.get('scene', 0)]['nodes']: knoten(i, np.eye(4))
    _CACHE[name] = out
    return [(m, g.copy()) for m, g in out]

def mat_y(deg):
    return trimesh.transformations.rotation_matrix(np.radians(deg), [0, 1, 0])

def setze(liste, gruppe, name, x=0, y=0, z=0, ry=0):
    T = trimesh.transformations.translation_matrix([x, y, z]) @ mat_y(ry)
    for mname, g in teil(name):
        g = g.copy(); g.apply_transform(T)
        liste.append((gruppe, MAT[mname][0], g))

L = []
HW, HD = 4, 5            # halbe Breite (x) und Tiefe (z) in Metern
WH = 3.12                # Wandhöhe
# Wände: Seite, Stückmitten, Drehung (Aussenseite des Stücks ist lokal +z)
seiten = {
    'px': ([(HW, z) for z in (-4, -2, 0, 2, 4)], 90,  ['FB', 'G', 'T', 'G', 'FB']),
    'mx': ([(-HW, z) for z in (-4, -2, 0, 2, 4)], -90, ['G', 'FB', 'G', 'FB', 'G']),
    'pz': ([(x, HD) for x in (-3, -1, 1, 3)], 0,    ['G', 'FS', 'FS', 'G']),
    'mz': ([(x, -HD) for x in (-3, -1, 1, 3)], 180, ['G', 'FS', 'FS', 'G']),
}
for s, (orte, ry, art) in seiten.items():
    for (x, z), a in zip(orte, art):
        if a == 'G':   # Fachwerk-Gitter liegt auf einer glatten Putzwand (das Gitter allein ist durchsichtig)
            setze(L, s, 'Wall_Plaster_Straight', x, 0, z, ry)
            setze(L, s, 'Wall_Plaster_WoodGrid', x, 0, z, ry)
        elif a == 'T':
            setze(L, s, 'Wall_Plaster_Door_Round', x, 0, z, ry)
        elif a == 'FB':
            setze(L, s, 'Wall_Plaster_Window_Wide_Round', x, 0, z, ry)
            setze(L, s, 'Window_Wide_Round1', x, 0, z, ry)
            setze(L, s, 'WindowShutters_Wide_Round_Open', x, 0, z, ry)
        elif a == 'FS':
            setze(L, s, 'Wall_Plaster_Window_Thin_Round', x, 0, z, ry)
            setze(L, s, 'Window_Thin_Round1', x, 0, z, ry)
            setze(L, s, 'WindowShutters_Thin_Round_Open', x, 0, z, ry)
# Eckpfosten
for sx in (-1, 1):
    for sz in (-1, 1):
        setze(L, f"ecke_{'px' if sx > 0 else 'mx'}{'pz' if sz > 0 else 'mz'}", 'Corner_Exterior_Wood', sx * HW, 0, sz * HD)
# Boden
for x in (-3, -1, 1, 3):
    for z in (-4, -2, 0, 2, 4):
        setze(L, 'boden', 'Floor_WoodDark', x, 0.01, z)
# Dach mit Giebeln und Kamin
setze(L, 'dach', 'Roof_RoundTiles_8x10', 0, WH, 0)
setze(L, 'dach', 'Roof_Front_Brick8', 0, WH, HD, 0)
setze(L, 'dach', 'Roof_Front_Brick8', 0, WH, -HD, 180)
setze(L, 'dach', 'Prop_Chimney', -2.2, WH + 1.3, 2.6)
# Einrichtung aus dem Baukasten
setze(L, 'innen', 'Prop_Crate', -3.1, 0, -4.1, 10)
setze(L, 'innen', 'Prop_Crate', -1.9, 0, -4.2, -8)
setze(L, 'innen', 'Prop_Crate', -3.0, 0, -2.95, 30)

# ---- zusammenfassen: je (Gruppe, Material) ein Netz ----
netze = {}
for grp, m, g in L:
    netze.setdefault((grp, m), []).append(g)

bin_ = bytearray()
J = {'asset': {'version': '2.0', 'generator': 'eldoria kithaus.py'}, 'buffers': [], 'bufferViews': [], 'accessors': [],
     'meshes': [], 'nodes': [], 'scenes': [{'nodes': []}], 'scene': 0, 'materials': [], 'textures': [], 'images': [],
     'samplers': [{'wrapS': 10497, 'wrapT': 10497, 'magFilter': 9729, 'minFilter': 9987}]}

def view(data, target=None):
    while len(bin_) % 4: bin_.append(0)
    off = len(bin_); bin_.extend(data)
    v = {'buffer': 0, 'byteOffset': off, 'byteLength': len(data)}
    if target: v['target'] = target
    J['bufferViews'].append(v); return len(J['bufferViews']) - 1

def acc(arr, typ, comp, target, mm=False):
    a = {'bufferView': view(arr.tobytes(), target), 'componentType': comp, 'count': int(arr.shape[0]), 'type': typ}
    if mm: a['min'] = arr.min(0).tolist(); a['max'] = arr.max(0).tolist()
    J['accessors'].append(a); return len(J['accessors']) - 1

def bild(datei, gr=512, q=82):
    im = Image.open(f'{TEX}/{datei}').convert('RGB').resize((gr, gr), Image.LANCZOS)
    b = io.BytesIO(); im.save(b, 'JPEG', quality=q)
    J['images'].append({'bufferView': view(b.getvalue()), 'mimeType': 'image/jpeg'})
    J['textures'].append({'source': len(J['images']) - 1, 'sampler': 0}); return len(J['textures']) - 1

mat_idx = {}
for kmat, (spiel, farbe, normal) in MAT.items():
    if spiel in mat_idx: continue
    m = {'name': spiel, 'pbrMetallicRoughness': {'metallicFactor': 0, 'roughnessFactor': 0.85}, 'doubleSided': True}
    if farbe:
        m['pbrMetallicRoughness']['baseColorTexture'] = {'index': bild(farbe)}
        m['normalTexture'] = {'index': bild(normal, 512, 85)}
    else:
        m['pbrMetallicRoughness']['baseColorFactor'] = [0.75, 0.85, 1.0, 0.25]; m['alphaMode'] = 'BLEND'
    J['materials'].append(m); mat_idx[spiel] = len(J['materials']) - 1

tris = 0
for (grp, m), gs in sorted(netze.items()):
    P, N, U, I = [], [], [], []; base = 0
    for g in gs:
        P.append(g.v); N.append(g.n); U.append(g.uv); I.append(g.f + base); base += len(g.v)
    P, N, U, I = map(np.concatenate, (P, N, U, I)); tris += len(I)
    prim = {'attributes': {'POSITION': acc(P, 'VEC3', 5126, 34962, True), 'NORMAL': acc(N, 'VEC3', 5126, 34962),
                           'TEXCOORD_0': acc(U, 'VEC2', 5126, 34962)},
            'indices': acc(I.reshape(-1), 'SCALAR', 5125, 34963), 'material': mat_idx[m]}
    J['meshes'].append({'name': f'{grp}|{m}', 'primitives': [prim]})
    J['nodes'].append({'name': f'{grp}|{m}', 'mesh': len(J['meshes']) - 1}); J['scenes'][0]['nodes'].append(len(J['nodes']) - 1)

J['extras'] = {'hw': HW, 'hd': HD, 'wh': WH, 'tuer': 1.1}
J['buffers'].append({'byteLength': len(bin_)})
js = json.dumps(J, separators=(',', ':')).encode()
while len(js) % 4: js += b' '
while len(bin_) % 4: bin_.append(0)
out = struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(bin_)) + struct.pack('<II', len(js), 0x4E4F534A) + js + struct.pack('<II', len(bin_), 0x004E4942) + bytes(bin_)
open(AUS, 'wb').write(out)
print(f'{AUS}: {len(out)/1e6:.2f} MB, {tris} Dreiecke, {len(J["meshes"])} Netze:', ', '.join(m['name'] for m in J['meshes']))
