"""Bewegungen für die Nachtspinne berechnen und in die (schon verkleinerte) GLB schreiben.

Meshys „intelligentes Rig“ liefert ein Skelett ohne Bewegungen: Wurzel Bone_000 im Körper, acht Beine mit je vier Knochen,
vorn = +z. Hier entstehen daraus idle (Atmen, Tasten), run (Vierfuss-Wechselschritt: L1 R2 L3 R4 gegen die anderen) und
hit (aufbäumen, Vorderbeine hoch, zuschlagen). Drehungen werden im Weltraum gedacht und in den Raum jedes Knochens umgerechnet.

Aufruf: python3 -I spinne_beweg.py EIN.glb AUS.glb
"""
import json
import struct
import sys

import numpy as np


def lies(p):
    d = open(p, 'rb').read()
    jl = struct.unpack('<I', d[12:16])[0]
    j = json.loads(d[20:20 + jl])
    o = 20 + jl
    bl = struct.unpack('<I', d[o:o + 4])[0]
    return j, bytearray(d[o + 8:o + 8 + bl])


def qmul(a, b):
    x1, y1, z1, w1 = a
    x2, y2, z2, w2 = b
    return np.array([w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2, w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
                     w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2, w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2])


def qinv(q):
    return np.array([-q[0], -q[1], -q[2], q[3]])


def qaxis(ax, ang):
    ax = np.asarray(ax, float)
    ax = ax / np.linalg.norm(ax)
    s = np.sin(ang / 2)
    return np.array([ax[0] * s, ax[1] * s, ax[2] * s, np.cos(ang / 2)])


def qrot(q, v):
    return qmul(qmul(q, np.array([v[0], v[1], v[2], 0.0])), qinv(q))[:3]


def main():
    src, dst = sys.argv[1], sys.argv[2]
    j, buf = lies(src)
    N = j['nodes']
    name = {n.get('name'): i for i, n in enumerate(N)}
    par = {}
    for i, n in enumerate(N):
        for c in n.get('children', []):
            par[c] = i

    def lrot(i):
        return np.array(N[i].get('rotation', [0, 0, 0, 1]), float)

    def wrot(i):
        q = lrot(i)
        return qmul(wrot(par[i]), q) if i in par else q

    def wpos(i):
        n = N[i]
        p = np.array(n.get('translation', [0, 0, 0]), float)
        if i in par:
            return wpos(par[i]) + qrot(wrot(par[i]), p)
        return p

    wurzel = name['Bone_000']
    huefte = [c for c in N[wurzel]['children'] if N[c].get('children') and N[c]['name'] != 'Bone_033']
    beine = []
    for h in huefte:
        kette = [h]
        while N[kette[-1]].get('children'):
            kette.append(N[kette[-1]]['children'][0])
        spitze = wpos(kette[-1])
        ansatz = wpos(h)
        beine.append({'k': kette, 'x': spitze[0], 'z': spitze[2], 'ansatz': ansatz, 'spitze': spitze})
    # Reihen von vorn (z gross) nach hinten, je Seite
    for s in (-1, 1):
        seite = sorted([b for b in beine if np.sign(b['x']) == s], key=lambda b: -b['z'])
        for r, b in enumerate(seite):
            b['reihe'] = r
            b['seite'] = s
    for b in beine:
        b['gruppe'] = (b['reihe'] + (0 if b['seite'] < 0 else 1)) % 2   # L1 R2 L3 R4 gegen R1 L2 R3 L4
    print('Beine:', [(N[b['k'][0]]['name'], 'L' if b['seite'] < 0 else 'R', b['reihe'] + 1, b['gruppe']) for b in beine])

    def welt_dreh(i, D):
        """Weltraum-Drehung D am Gelenk i: lokale Drehung so ändern, dass der Knochen samt Kindern um D gedreht ist."""
        P = wrot(par[i])
        return qmul(qmul(qmul(qinv(P), D), P), lrot(i))

    def bein_q(b, schwung, heben, beugen=None):
        """Hüfte: Schwung um die Hochachse (vor/zurück) und Heben um die waagrechte Querachse; Knie (2. Knochen) beugen."""
        d = b['spitze'] - b['ansatz']
        dh = np.array([d[0], 0, d[2]])
        dh /= np.linalg.norm(dh)
        quer = np.cross(dh, [0, 1, 0])          # waagrecht, quer zum Bein
        # Vorzeichen so, dass positives Heben die Spitze anhebt
        if qrot(qaxis(quer, .3), d)[1] < d[1]:
            quer = -quer
        vor = -np.sign(b['x'])                   # Schwung nach vorn: Spitze Richtung +z
        D = qmul(qaxis([0, 1, 0], schwung * vor), qaxis(quer, heben))
        out = {b['k'][0]: welt_dreh(b['k'][0], D)}
        if beugen is not None:
            k = b['k'][1]
            out[k] = welt_dreh(k, qaxis(quer, beugen))   # Weltachse in Ruhelage – genügt für kleine Winkel
        return out

    T0 = np.array(N[wurzel].get('translation', [0, 0, 0]), float)
    R0 = lrot(wurzel)

    clips = {}
    # --- rennen: 0.5 s, Wechselschritt
    n, dur = 16, .5
    ts = np.linspace(0, dur, n + 1)
    run = {'t': ts, 'q': {}, 'p': []}
    for t in ts:
        ph = t / dur * 2 * np.pi
        for b in beine:
            f = ph + (np.pi if b['gruppe'] else 0)
            sw = np.radians(22) * np.sin(f)
            he = np.radians(18) * max(0.0, np.cos(f))          # in der Vorschwung-Hälfte angehoben
            for k, q in bein_q(b, sw, he, np.radians(-10) * max(0.0, np.cos(f))).items():
                run['q'].setdefault(k, []).append(q)
        run['p'].append(T0 + [0, .03 * abs(np.sin(ph * 2)), 0])
        run['q'].setdefault(wurzel, []).append(qmul(qaxis([0, 0, 1], np.radians(2.5) * np.sin(ph)), R0))
    clips['run'] = run
    # --- stehen: 2 s, atmen und tasten
    n, dur = 20, 2.0
    ts = np.linspace(0, dur, n + 1)
    idle = {'t': ts, 'q': {}, 'p': []}
    for t in ts:
        ph = t / dur * 2 * np.pi
        for b in beine:
            vorn = b['reihe'] == 0
            sw = np.radians(3 if not vorn else 7) * np.sin(ph + b['reihe'] * .8 + (0 if b['seite'] < 0 else 1.6))
            he = np.radians(9) * max(0.0, np.sin(2 * ph + (0 if b['seite'] < 0 else np.pi))) if vorn else 0.0
            for k, q in bein_q(b, sw, he).items():
                idle['q'].setdefault(k, []).append(q)
        idle['p'].append(T0 + [0, .02 * np.sin(ph), 0])
        idle['q'].setdefault(wurzel, []).append(R0)
    clips['idle'] = idle
    # --- angreifen: 0.6 s, aufbäumen (vorne hoch), Vorderbeine heben, zuschlagen
    n, dur = 18, .6
    ts = np.linspace(0, dur, n + 1)
    hit = {'t': ts, 'q': {}, 'p': []}
    for t in ts:
        u = t / dur
        auf = np.sin(min(u / .55, 1) * np.pi / 2) if u < .55 else max(0.0, 1 - (u - .55) / .2)   # hoch, dann schnell runter
        nach = max(0.0, 1 - abs(u - .82) / .18) if u > .64 else 0.0                              # kleiner Nachfedern
        for b in beine:
            if b['reihe'] == 0:
                he, sw = np.radians(70) * auf, np.radians(15) * auf
            elif b['reihe'] == 1:
                he, sw = np.radians(25) * auf, 0.0
            else:
                he, sw = np.radians(-8) * auf, 0.0
            for k, q in bein_q(b, sw, he).items():
                hit['q'].setdefault(k, []).append(q)
        hit['p'].append(T0 + [0, .12 * auf - .05 * nach, .1 * nach])
        hit['q'].setdefault(wurzel, []).append(qmul(qaxis([1, 0, 0], -np.radians(28) * auf + np.radians(8) * nach), R0))
    clips['hit'] = hit

    # --- in die Datei schreiben
    def add(arr, typ, mm=False):
        arr = np.ascontiguousarray(arr, np.float32)
        while len(buf) % 4:
            buf.append(0)
        j['bufferViews'].append({'buffer': 0, 'byteOffset': len(buf), 'byteLength': arr.nbytes})
        buf.extend(arr.tobytes())
        a = {'bufferView': len(j['bufferViews']) - 1, 'componentType': 5126, 'count': int(arr.shape[0]), 'type': typ}
        if mm:
            a['min'] = [float(arr.min())]
            a['max'] = [float(arr.max())]
        j['accessors'].append(a)
        return len(j['accessors']) - 1

    j['animations'] = []
    for nm, c in clips.items():
        ti = add(c['t'], 'SCALAR', True)
        ch, sa = [], []
        for k, qs in c['q'].items():
            qs = np.array(qs)
            for i in range(1, len(qs)):                 # kürzester Weg zwischen Nachbarbildern
                if np.dot(qs[i], qs[i - 1]) < 0:
                    qs[i] = -qs[i]
            sa.append({'input': ti, 'output': add(qs, 'VEC4'), 'interpolation': 'LINEAR'})
            ch.append({'sampler': len(sa) - 1, 'target': {'node': int(k), 'path': 'rotation'}})
        sa.append({'input': ti, 'output': add(np.array(c['p']), 'VEC3'), 'interpolation': 'LINEAR'})
        ch.append({'sampler': len(sa) - 1, 'target': {'node': wurzel, 'path': 'translation'}})
        j['animations'].append({'name': nm, 'channels': ch, 'samplers': sa})
        print('Bewegung', nm, len(ch), 'Spuren,', len(c['t']), 'Bilder')
    j['buffers'] = [{'byteLength': len(buf)}]
    js = json.dumps(j, separators=(',', ':')).encode()
    js += b' ' * ((4 - len(js) % 4) % 4)
    bb = bytes(buf) + b'\0' * ((4 - len(buf) % 4) % 4)
    with open(dst, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(bb)))
        f.write(struct.pack('<I', len(js)) + b'JSON' + js)
        f.write(struct.pack('<I', len(bb)) + b'BIN\0' + bb)
    print(dst, 'geschrieben')


main()
