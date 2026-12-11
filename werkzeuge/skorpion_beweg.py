"""Bewegungen für den Riesenskorpion berechnen und in die (schon verkleinerte) GLB schreiben.

Meshys „intelligentes Rig“: Wurzel Bone_000, Vorderkörper Bone_001 (Scheren, vordere Beine, Mundwerkzeuge),
Schwanz als lange Kette ab Bone_010, vorn = +z. Erkannt wird nach Lage: Beine enden am Boden (Spitze tief),
Scheren vorn und höher, der Schwanz ist die längste Kette. Bewegungen: idle (Schwanz pendelt, Scheren zucken),
run (Wechselschritt), hit (Stachel schnellt über den Kopf nach vorn, Scheren schnappen). Die Stich-Haltung
(Wurzel 90° vor, Schwanzende 80° gestreckt) ist so gesucht, dass die Spitze über dem Kopf landet.

Aufruf: python3 -I skorpion_beweg.py EIN.glb AUS.glb
"""
import importlib.util
import sys

import numpy as np

spec = importlib.util.spec_from_file_location('sb', __file__.replace('skorpion_beweg.py', 'spinne_beweg.py'))
src = open(spec.origin).read().split('\ndef main')[0]
H = {}
exec(src, H)
lies, qmul, qinv, qaxis, qrot = H['lies'], H['qmul'], H['qinv'], H['qaxis'], H['qrot']


def main():
    import json
    import struct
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
        return qmul(wrot(par[i]), lrot(i)) if i in par else lrot(i)

    def wpos(i):
        p = np.array(N[i].get('translation', [0, 0, 0]), float)
        return wpos(par[i]) + qrot(wrot(par[i]), p) if i in par else p

    def kette(h):
        k = [h]
        while N[k[-1]].get('children'):
            k.append(N[k[-1]]['children'][0])
        return k

    wurzel = name['Bone_000']
    vorder = name['Bone_001']
    starts = [c for c in N[wurzel]['children'] if c != vorder] + list(N[vorder]['children'])
    ketten = [kette(s) for s in starts if N[s].get('children')]
    schwanz = max(ketten, key=len)
    beine, scheren = [], []
    for k in ketten:
        if k is schwanz:
            continue
        sp = wpos(k[-1])
        info = {'k': k, 'spitze': sp, 'ansatz': wpos(k[0]), 'x': sp[0], 'z': sp[2]}
        (beine if sp[1] < .2 else scheren).append(info)
    for b in beine:
        b['seite'] = -1 if b['x'] < 0 else 1
    zs = sorted({round(b['z'], 1) for b in beine}, reverse=True)
    for b in beine:
        b['reihe'] = zs.index(round(b['z'], 1))
        b['gruppe'] = (b['reihe'] + (0 if b['seite'] < 0 else 1)) % 2
    print('Schwanz', len(schwanz), 'Glieder; Beine', [(N[b['k'][0]]['name'], b['seite'], b['reihe'], b['gruppe']) for b in beine],
          '; Scheren', [N[s['k'][0]]['name'] for s in scheren])

    def welt_dreh(i, D):
        P = wrot(par[i])
        return qmul(qmul(qmul(qinv(P), D), P), lrot(i))

    def quer_von(b):
        d = b['spitze'] - b['ansatz']
        dh = np.array([d[0], 0, d[2]])
        dh /= np.linalg.norm(dh)
        q = np.cross(dh, [0, 1, 0])
        if qrot(qaxis(q, .3), d)[1] < d[1]:
            q = -q
        return q

    def bein_q(b, schwung, heben):
        vor = -np.sign(b['x']) if abs(b['x']) > .05 else 1
        D = qmul(qaxis([0, 1, 0], schwung * vor), qaxis(quer_von(b), heben))
        return {b['k'][0]: welt_dreh(b['k'][0], D)}

    def schwanz_q(nick, gier):
        """Schwanz biegen: jedes der ersten Glieder um die Querachse (x, + = Stachel nach vorn) und etwas seitlich."""
        out = {}
        w = [.3, .24, .2, .16, .12, .08]
        for i, kn in enumerate(schwanz[:len(w)]):
            out[kn] = welt_dreh(kn, qmul(qaxis([0, 1, 0], gier * w[i]), qaxis([1, 0, 0], nick * w[i])))
        return out

    def schere_q(s, heben, zu):
        q = quer_von(s)
        D = qmul(qaxis([0, 1, 0], zu * (-np.sign(s['x']) if abs(s['x']) > .05 else 1)), qaxis(q, heben))
        return {s['k'][0]: welt_dreh(s['k'][0], D)}

    def schwanz_stich(a, b):
        """Stich: Schwanzwurzel kippt um a nach vorn, die hinteren Glieder strecken sich um insgesamt b (negativ = strecken).
        Mit a = 90°, b = -80° steht der Stachel über dem Kopf (ausgerechnet, siehe Kommentar oben)."""
        out = {schwanz[0]: welt_dreh(schwanz[0], qaxis([1, 0, 0], a))}
        ende = schwanz[3:8]
        for kn in ende:
            out[kn] = welt_dreh(kn, qaxis([1, 0, 0], b / len(ende)))
        for kn in schwanz[1:3] + schwanz[8:]:
            out[kn] = lrot(kn)
        return out

    T0 = np.array(N[wurzel].get('translation', [0, 0, 0]), float)
    R0 = lrot(wurzel)
    clips = {}

    def neu(ts):
        return {'t': ts, 'q': {}, 'p': []}

    def put(c, d):
        for k, q in d.items():
            c['q'].setdefault(k, []).append(q)

    # rennen: 0.45 s
    ts = np.linspace(0, .45, 17)
    run = neu(ts)
    for t in ts:
        ph = t / .45 * 2 * np.pi
        for b in beine:
            f = ph + (np.pi if b['gruppe'] else 0)
            put(run, bein_q(b, np.radians(20) * np.sin(f), np.radians(16) * max(0.0, np.cos(f))))
        put(run, schwanz_q(np.radians(-6) + np.radians(4) * np.sin(2 * ph), np.radians(5) * np.sin(ph)))
        for s in scheren:
            put(run, schere_q(s, np.radians(6) * np.sin(2 * ph), 0.0))
        run['p'].append(T0 + [0, .025 * abs(np.sin(2 * ph)), 0])
        put(run, {wurzel: R0})
    clips['run'] = run
    # stehen: 2.4 s
    ts = np.linspace(0, 2.4, 25)
    idle = neu(ts)
    for t in ts:
        ph = t / 2.4 * 2 * np.pi
        for b in beine:
            put(idle, bein_q(b, np.radians(2.5) * np.sin(ph + b['reihe']), 0.0))
        put(idle, schwanz_q(np.radians(8) * np.sin(ph), np.radians(10) * np.sin(ph * 2)))
        for s in scheren:
            put(idle, schere_q(s, np.radians(8) * max(0.0, np.sin(2 * ph)), np.radians(6) * np.sin(3 * ph)))
        idle['p'].append(T0 + [0, .015 * np.sin(ph), 0])
        put(idle, {wurzel: R0})
    clips['idle'] = idle
    # angreifen: 0.7 s – ausholen (Schwanz zurück), Stich über den Kopf nach vorn, zurück
    ts = np.linspace(0, .7, 22)
    hit = neu(ts)
    for t in ts:
        u = t / .7
        if u < .35:
            st = -.3 * np.sin(u / .35 * np.pi / 2)          # zurückziehen
        elif u < .5:
            st = -.3 + 1.3 * (u - .35) / .15                 # zustechen (schnell)
        elif u < .62:
            st = 1.0                                         # kurz halten
        else:
            st = 1.0 * (1 - (u - .62) / .38)                 # zurück in Ruhe
        for b in beine:
            put(hit, bein_q(b, 0.0, np.radians(-5) * max(0.0, st)))
        put(hit, schwanz_stich(np.radians(90) * st, np.radians(-80) * max(0.0, st)))
        for s in scheren:
            put(hit, schere_q(s, np.radians(30) * max(0.0, st), np.radians(18) * max(0.0, st)))
        hit['p'].append(T0 + [0, -.03 * max(0.0, st), .08 * max(0.0, st)])
        put(hit, {wurzel: qmul(qaxis([1, 0, 0], np.radians(6) * max(0.0, st)), R0)})
    clips['hit'] = hit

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
            assert len(qs) == len(c['t']), (nm, k, len(qs))
            for i in range(1, len(qs)):
                if np.dot(qs[i], qs[i - 1]) < 0:
                    qs[i] = -qs[i]
            sa.append({'input': ti, 'output': add(qs, 'VEC4'), 'interpolation': 'LINEAR'})
            ch.append({'sampler': len(sa) - 1, 'target': {'node': int(k), 'path': 'rotation'}})
        sa.append({'input': ti, 'output': add(np.array(c['p']), 'VEC3'), 'interpolation': 'LINEAR'})
        ch.append({'sampler': len(sa) - 1, 'target': {'node': wurzel, 'path': 'translation'}})
        j['animations'].append({'name': nm, 'channels': ch, 'samplers': sa})
        print('Bewegung', nm, len(ch), 'Spuren')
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
