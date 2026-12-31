"""Generates assets/icon.svg: a bouquet of baby's breath made of equilateral triangles.

1. Draw a bouquet as an SVG, by random branching.
2. Render it with a headless browser.
3. Split a hexagon into 6 equilateral triangles, and each of those into 4 smaller ones,
   again and again, wherever one flat color is not good enough.

Every random number comes from a fixed seed, so the same settings give the same icon.

Usage: python scripts/generate-icon.py [output.svg]
Requires numpy, scipy, Pillow, and Microsoft Edge or Chrome (set BROWSER to its path if it is not found).
"""
import math
import os
import random
import shutil
import subprocess
import sys
import tempfile
from math import cos, pi, sin
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter

# ---- settings ----
BACKGROUND = np.array((47, 130, 150.0))
BACKGROUND_HEX = '#2f8296'
SHADOW = np.array((3, 38, 54))
WHITE = np.array((255, 255, 255.0))

BOUQUET_SEED = 6
BOUQUET_SCALE, BOUQUET_CENTER = 0.765, (250, 268)

RADIUS = 252  # side of the hexagon, in the 512 x 512 view box
MIN_DEPTH = 5  # depth of the smallest triangles; one more halves their side
TRIANGLE_COST = 1800  # higher: fewer, larger triangles
REPEAT_COST = 1.4  # higher: less of the same size side by side
SIZE_NOISE = 0.3  # randomness when deciding whether to split
TONE_NOISE = 0.04  # random difference in brightness between triangles
FLOWER_GAMMA, STEM_GAMMA = 0.85, 0.7  # lower: whiter

HUGE_RANK = 8  # which depth-2 triangle becomes the huge one, in order of how much blossom it holds
# large triangles placed among the flowers: (depth, count, least share of white, least distance)
ACCENTS = ((3, 5, 0.2, 46), (4, 13, 0.27, 24))
SPLIT_SEED, ACCENT_SEED, TONE_SEED = 8, 90, 9

# ---- 1. bouquet ----
TIE = (192, 402)
AXIS = math.radians(-67.5)
rng = random.Random(BOUQUET_SEED)
U = rng.uniform
D = math.radians


def num(v):
    return f'{v:.1f}'.rstrip('0').rstrip('.').replace('-0.', '-.') if abs(v) >= 0.05 else '0'


def P(x, y):
    return f'{num(x)} {num(y)}'


def shaded(d, opacity):
    return f'<path fill="#fff" d="{d}"/><path fill="currentColor" fill-opacity="{opacity}" d="{d}"/>'


def petal(angle, r, w):
    """One petal with a softly toothed outer edge."""
    pt = lambda t, q: P(cos(angle + t) * q, sin(angle + t) * q)
    n = 3
    d = 'M' + pt(0, 0) + 'Q' + pt(-w * 1.15, r * 0.55) + ' ' + pt(-w, r * U(0.86, 0.94))
    for i in range(n):
        t0, t1 = -w + 2 * w * i / n, -w + 2 * w * (i + 1) / n
        d += 'Q' + pt((t0 + t1) / 2, r * U(1.08, 1.2)) + ' ' + pt(t1, r * (U(0.88, 0.96) if i < n - 1 else U(0.86, 0.94)))
    return d + 'Q' + pt(w * 1.15, r * 0.55) + ' ' + pt(0, 0) + 'Z'


def front_flower():
    o = ''
    for n, r, s in ((8, 10, 0.34), (7, 7.7, 0.2), (5, 5.3, 0.08), (3, 3, 0)):
        k = U(0, 6)
        for i in range(n):
            o += shaded(petal(k + 2 * pi * i / n + U(-0.12, 0.12), r * U(0.9, 1.08), pi / n * U(0.95, 1.2)), round(s * U(0.7, 1.25), 2))
    return o


def side_flower():
    """Opens toward -y out of its calyx at the origin."""
    o = ''
    for n, r, spread, s in ((6, 15, 1.12, 0.36), (6, 13.5, 0.85, 0.2), (4, 11.5, 0.55, 0.07), (3, 9, 0.3, 0)):
        for i in rng.sample(range(n), n):
            a = -pi / 2 + spread * (2 * i / (n - 1) - 1) + U(-0.08, 0.08)
            o += shaded(petal(a, r * U(0.92, 1.08), 0.27 * U(0.9, 1.2)), round(s * U(0.7, 1.25), 2))
    return o + shaded('M-1.2 1.5C-3.4-.5-3.6-4-3-6.2L-1.5-4.6L0-6.6L1.5-4.6L3-6.2C3.6-4 3.4-.5 1.2 1.5Z', 0.42)


def bud(opening):
    o = shaded('M-1.6-4C-2.6-8-1.2-10 0-10.4C1.4-10 2.6-8 1.6-4Z', 0.05) if opening else ''
    o += shaded('M-.8 1C-3.2-.4-3.2-4.6-1.6-6.4L0-7.6L1.6-6.4C3.2-4.6 3.2-.4 .8 1Z', 0.3)
    return o + '<path d="M0 .4V-6.4" stroke="currentColor" stroke-opacity=".4" stroke-width=".6"/>'


class Layer:
    """Stems with flowers and buds that do not cover each other."""

    def __init__(self, size):
        self.size, self.taken, self.tips, self.stems = size, [], [], []

    def is_free(self, c, r):
        return math.hypot(c[0] - 256, c[1] - 256) < 238 - r and all(math.hypot(c[0] - x, c[1] - y) > (r + q) * 0.9 for x, y, q in self.taken)

    def edge(self, p, d, q, w0, w1):
        """Tapered curve leaving p in direction d. Returns the direction it arrives at q."""
        length = math.hypot(q[0] - p[0], q[1] - p[1])
        c = (p[0] + cos(d) * length * 0.42, p[1] + sin(d) * length * 0.42)
        off = lambda v, t, w: P(v[0] - sin(t) * w / 2, v[1] + cos(t) * w / 2)
        e, m, wm = math.atan2(q[1] - c[1], q[0] - c[0]), math.atan2(q[1] - p[1], q[0] - p[0]), (w0 + w1) / 2
        self.stems.append(f'M{off(p, d, w0)}Q{off(c, m, wm)} {off(q, e, w1)}L{off(q, e, -w1)}Q{off(c, m, -wm)} {off(p, d, -w0)}Z')
        return e

    def node(self, p, a, w):
        """Swollen joint with a pair of tiny bracts."""
        r = num(w * 0.75)
        self.stems.append(f'M{P(p[0] - w * .75, p[1])}a{r} {r} 0 1 0 {num(w * 1.5)} 0a{r} {r} 0 1 0 {num(-w * 1.5)} 0Z')
        for k in (-1, 1):
            b = a + k * D(U(28, 48))
            length = w * 1.1 + U(2, 4)
            n = (cos(b + pi / 2) * w * 0.42, sin(b + pi / 2) * w * 0.42)
            self.stems.append(f'M{P(p[0] + n[0], p[1] + n[1])}L{P(p[0] + cos(b) * length, p[1] + sin(b) * length)}L{P(p[0] - n[0], p[1] - n[1])}Z')

    def tip(self, p, d, a, length, w):
        kind = 'flower' if U(0, 1) < 0.62 else 'bud'
        for k, l in ((kind, length), (kind, length * 0.7), ('bud', length), ('bud', length * 0.6), ('bud', length * 1.3)):
            q = (p[0] + cos(a) * l, p[1] + sin(a) * l)
            z = (U(0.95, 1.45) if k == 'flower' else U(0.75, 1.1)) * self.size
            r = 10 * z if k == 'flower' else 4 * z
            side = k == 'flower' and U(0, 1) < 0.45
            ahead = 8 * z if side else 4 * z if k == 'bud' else 0
            c = (q[0] + cos(a) * ahead, q[1] + sin(a) * ahead)
            if self.is_free(c, r):
                break
        else:
            return False
        e = self.edge(p, d, q, w, 0.95)
        self.taken.append((*c, r))
        shape = f'side{rng.randrange(3)}' if side else f'front{rng.randrange(4)}' if k == 'flower' else f'bud{rng.randrange(2)}'
        sy = z if side or k == 'bud' else z * U(0.72, 1)
        self.tips.append(f'<use href="#{shape}" transform="translate({P(*q)})rotate({math.degrees(e) + 90:.0f})scale({z:.2f} {sy:.2f})"/>')
        return True

    def spray(self, p, d, a, length, n, w):
        """Forks in two n times, often with a flower on a short stalk in the fork."""
        if n == 0:
            return self.tip(p, d, a, length, w)
        q = (p[0] + cos(a) * length, p[1] + sin(a) * length)
        if math.hypot(q[0] - 256, q[1] - 256) > 222:
            return self.tip(p, d, a, length * 0.5, w)
        mark, w1 = len(self.stems), w * 0.8
        e = self.edge(p, d, q, w, w1)
        k = rng.choice((-1, 1))
        up = lambda x: x + 0.12 * sin(-pi / 2 - x)  # shoots bend slightly toward the light
        ok = self.spray(q, e + k * D(12), up(a + k * D(U(15, 29))), length * U(0.68, 0.88), n - 1, w1 * 0.9)
        ok |= self.spray(q, e - k * D(18), up(a - k * D(U(26, 46))), length * U(0.58, 0.8), n - 1 if U(0, 1) < 0.75 else max(0, n - 2), w1 * 0.78)
        if n <= 2 and U(0, 1) < 0.65:
            ok |= self.tip(q, e, a + D(U(-9, 9)), length * U(0.4, 0.7), w1 * 0.7)
        if ok:
            self.node(q, e, w1)
        else:
            del self.stems[mark:]
        return ok

    def main_stem(self, offset, lean, lengths, side, w, below):
        p = (TIE[0] + cos(AXIS + pi / 2) * offset, TIE[1] + sin(AXIS + pi / 2) * offset)
        b = AXIS + pi + D(-offset * 1.5 + U(-2, 2))
        self.edge(p, AXIS + pi, (p[0] + cos(b) * below, p[1] + sin(b) * below), w, w * 0.95)
        d, a = AXIS + D(lean * 0.45), AXIS + D(lean)
        for length in lengths:
            q = (p[0] + cos(a) * length, p[1] + sin(a) * length)
            d = self.edge(p, d, q, w, w * 0.86)
            w *= 0.86
            p = q
            self.node(p, d, w)
            self.spray(p, d + side * D(20), d + side * D(U(32, 44)), U(44, 56), 3, w * 0.72)
            side = -side
            a = d + side * D(U(2, 7))
        self.spray(p, d, a, U(38, 46), 4, w * 0.85)

    def svg(self, opacity):
        d = ''.join(self.stems)
        return f'<g opacity="{opacity}">{shaded(d, .14)}{"".join(self.tips)}</g>'


def twine():
    turns = []
    for i in range(6):
        y, w = -13 + i * 4.7, 12.5 + abs(i - 2.5) * 0.35 + U(-0.3, 0.6)
        turns.append(f'M{P(-w, y + U(-1, .6))}Q{P(U(-2, 2), y + 4.6 + U(-.6, .6))} {P(w, y + U(-1.2, .8))}')
    turns += ['M-12.5 9Q-3 4 12.8 -10', 'M11.5 12C19 15 17 25 26 31']
    o = ''
    for d in turns:
        o += f'<path d="{d}" stroke="currentColor" stroke-width="5.6"/><path d="{d}" stroke="#fff" stroke-width="4"/>'
        o += f'<path d="{d}" stroke="currentColor" stroke-opacity=".38" stroke-width="3.4" stroke-linecap="butt" stroke-dasharray=".7 1.9"/>'
    # a solid patch over the turns, so that large white triangles fit the tie
    o += '<path d="M-15-15L15-16L14 15L-14 16Z" fill="#fff"/>'
    return f'<g transform="translate({P(*TIE)})rotate({math.degrees(AXIS) + 90:.1f})" fill="none" stroke-linecap="round">{o}</g>'


def draw_bouquet():
    shapes = [(f'front{i}', front_flower()) for i in range(4)] + [(f'side{i}', side_flower()) for i in range(3)] + [(f'bud{i}', bud(i)) for i in range(2)]
    defs = ''.join(f'<g id="{name}">{shape}</g>' for name, shape in shapes)
    back, front = Layer(0.74), Layer(1)
    back.main_stem(-5, -14, (150, 70), 1, 3.6, 50)
    back.main_stem(5, 16, (140, 74), -1, 3.6, 56)
    front.main_stem(-8.5, -27, (132, 80), 1, 4.6, 46)
    front.main_stem(8.5, 26, (138, 80), 1, 4.6, 50)
    front.main_stem(0, 1, (166, 86), -1, 4.8, 62)
    twine()  # thrown away: the chosen icon was made with the second set of random turns
    transform = f'translate({BOUQUET_CENTER[0]} {BOUQUET_CENTER[1]})scale({BOUQUET_SCALE})translate(-256 -256)'
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" color="{BACKGROUND_HEX}"><defs>{defs}</defs>'
            f'<rect width="512" height="512" fill="currentColor"/><g transform="{transform}">{back.svg(.5)}{front.svg(1)}{twine()}</g></svg>')


# ---- 2. rendering ----
def find_browser():
    candidates = [os.environ.get('BROWSER'), shutil.which('msedge'), shutil.which('google-chrome'), shutil.which('chromium')]
    for root in ('C:/Program Files (x86)', 'C:/Program Files'):
        candidates += [f'{root}/Microsoft/Edge/Application/msedge.exe', f'{root}/Google/Chrome/Application/chrome.exe']
    for path in candidates:
        if path and Path(path).is_file():
            return path
    sys.exit('No browser found. Set BROWSER to the path of Edge or Chrome.')


def render(svg):
    """Returns the drawing as RGB pixels, 4 per unit."""
    tmp = tempfile.mkdtemp()
    try:
        page, png = Path(tmp, 'page.html'), Path(tmp, 'page.png')
        Path(tmp, 'bouquet.svg').write_text(svg, encoding='utf-8')
        page.write_text('<body style="margin:0"><img src="bouquet.svg" width="2048">', encoding='utf-8')
        subprocess.run([find_browser(), '--headless', '--disable-gpu', '--hide-scrollbars', f'--user-data-dir={Path(tmp, "profile")}',
                        '--window-size=2048,2048', f'--screenshot={png}', page.as_uri()], check=True, capture_output=True, timeout=60)
        with Image.open(png) as image:
            return np.asarray(image.convert('RGB')).astype(np.float32)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)  # the browser may still hold files of its profile


# ---- 3. triangles ----
# Corners are kept in lattice coordinates: one unit is the side of the hexagon, along two axes 60 degrees apart.
E1 = np.array((cos(pi / 6), sin(pi / 6))) * RADIUS
E2 = np.array((0, 1.0)) * RADIUS
CORNERS = [(1, 0), (0, 1), (-1, 1), (-1, 0), (0, -1), (1, -1)]
ROOTS = [np.array([(0, 0), CORNERS[k], CORNERS[(k + 1) % 6]], float) for k in range(6)]
SAMPLE_DEPTH, GRID_DEPTH = 9, 6
KNOT = np.array([(TIE[i] - 256) * BOUQUET_SCALE + BOUQUET_CENTER[i] for i in (0, 1)])
KNOT_RADIUS, STEM_RADIUS = 20, 118  # around the knot, up to where the flowers begin


def children(t):
    a, b, c = t[..., 0, :], t[..., 1, :], t[..., 2, :]
    ab, bc, ca = (a + b) / 2, (b + c) / 2, (c + a) / 2
    return np.stack([np.stack(x, -2) for x in ((a, ab, ca), (ab, b, bc), (ca, bc, c), (bc, ca, ab))], -3)


def center(t):
    return t.mean(0)[0] * E1 + t.mean(0)[1] * E2 + 256


def white_share(color):
    return max(0, min(1, (color[0] - BACKGROUND[0]) / (255 - BACKGROUND[0])))


def circumradius(depth):
    return RADIUS / 2 ** depth / math.sqrt(3)


def cell_key(t, depth):
    return (depth,) + tuple(np.round(t.sum(0) * 4096).astype(int))


def sample(image):
    """Colors of the 4 ** SAMPLE_DEPTH cells of each root, ordered so that a reshape gives the children."""
    t = np.array(ROOTS)
    for _ in range(SAMPLE_DEPTH):
        t = children(t).reshape(-1, 3, 2)
    c = t.mean(1)
    q = np.clip(((c[:, :1] * E1 + c[:, 1:] * E2 + 256) * 4).astype(int), 0, 2047)
    return image[q[:, 1], q[:, 0]].reshape(6, -1, 3)


def cells_at(pixels, depth):
    def walk(px, t, d):
        if d == depth:
            yield white_share(px.mean(0)), center(t), cell_key(t, d), d
        else:
            for p, child in zip(px.reshape(4, -1, 3), children(t)):
                yield from walk(p, child, d + 1)
    for px, root in zip(pixels, ROOTS):
        yield from walk(px, root, 0)


def choose_accents(pixels):
    """One huge triangle, then smaller ones at random, preferring cells that hold more blossom."""
    clear = lambda c: np.linalg.norm(c[1] - KNOT) > STEM_RADIUS + circumradius(c[3]) * 0.6
    huge = sorted((c for c in cells_at(pixels, 2) if clear(c)), key=lambda c: -c[0])[HUGE_RANK - 1]
    chosen = [huge[1:]]
    r = random.Random(ACCENT_SEED)
    for depth, count, least, gap in ACCENTS:
        ranked = sorted(((r.random() ** (1 / c[0] ** 1.5), c) for c in cells_at(pixels, depth) if c[0] > least and clear(c)), key=lambda x: -x[0])
        placed = 0
        for _, (_, p, key, _) in ranked:
            if placed >= count:
                break
            if all(np.linalg.norm(p - q) > max((circumradius(depth) + circumradius(e)) * 0.95, gap if e == depth else 0) for q, _, e in chosen):
                chosen.append((p, key, depth))
                placed += 1
    return chosen


def subdivide(pixels, accents, seed, density):
    """Picks the split with the lowest total of color error and cost per triangle."""
    r = random.Random(seed)
    keys = {key for _, key, _ in accents}

    def solve(px, t, d):
        color = px.mean(0)
        variance = float(((px - color) ** 2).sum(1).mean() / 3)
        c = center(t)
        if variance < 0.5:
            return 0, [(t, d, color, 'flower')]
        if cell_key(t, d) in keys:
            return -1e9, [(t, d, color, 'accent')]
        distance = np.linalg.norm(c - KNOT)
        knot, stem = distance < KNOT_RADIUS, KNOT_RADIUS <= distance < STEM_RADIUS
        noise = 1 if stem else math.exp(r.gauss(0, SIZE_NOISE))
        # keep stems thin, and surround accents with small triangles
        split = d < 4 and variance > 25 or stem and d < MIN_DEPTH and variance > 140
        if not split and d < MIN_DEPTH and variance > 60:
            split = any(np.linalg.norm(p - c) < RADIUS / 2 ** e * 0.82 for p, _, e in accents)
        size = 4 ** (GRID_DEPTH - d)
        own = variance * (0.45 if knot and d < MIN_DEPTH else 1) * noise * size + TRIANGLE_COST
        if density is not None and not knot and not stem:
            x, y = np.minimum(127, (c / 4).astype(int))
            own += REPEAT_COST * TRIANGLE_COST * size * density[d][y, x]
        leaf = [(t, d, color, 'stem' if stem else 'flower')]
        if d >= MIN_DEPTH:
            return own, leaf
        total, cells = 0, []
        for p, child in zip(px.reshape(4, -1, 3), children(t)):
            cost, found = solve(p, child, d + 1)
            total += cost
            cells += found
        return (total, cells) if split or total < own else (own, leaf)

    return [cell for px, root in zip(pixels, ROOTS) for cell in solve(px, root, 0)[1]]


def size_density(cells):
    """Share of each triangle size around every point."""
    grid = np.zeros((GRID_DEPTH + 1, 128, 128))
    for t, d, _, _ in cells:
        x, y = np.minimum(127, (center(t) / 4).astype(int))
        grid[d, y, x] += 4 ** (GRID_DEPTH - d)
    blurred = np.stack([gaussian_filter(layer, 4.4 if d < 5 else 3.2) for d, layer in enumerate(grid)])
    return blurred / (blurred.sum(0) + 1e-6)


def triangulate(pixels):
    accents = choose_accents(pixels)
    cells, density = subdivide(pixels, accents, SPLIT_SEED, None), None
    for i in range(8):  # each pass pays for repeating the sizes chosen in the passes before
        latest = size_density(cells)
        density = latest if density is None else density * 0.55 + latest * 0.45
        cells = subdivide(pixels, accents, SPLIT_SEED + i, density)
    return cells


def to_svg(cells):
    n = 2 ** GRID_DEPTH
    r = random.Random(TONE_SEED)
    paths = {}
    for t, d, color, kind in cells:
        share = max(0, min(1, (white_share(color) - 0.04) / 0.82)) ** (STEM_GAMMA if kind == 'stem' else FLOWER_GAMMA)
        if kind == 'accent':
            share = min(0.97, 0.5 + share * 0.62)
        elif d <= 4 and share > 0.12:
            share = min(0.95, share * 1.12)
        color = BACKGROUND + (WHITE - BACKGROUND) * share
        tone = r.uniform(-1, 1) * TONE_NOISE * (1 if share < 0.1 else 0.5)
        color = color + (WHITE - color if tone > 0 else color - SHADOW) * tone
        name = '#' + ''.join(f'{int(min(255, round(v / 3) * 3)):02x}' for v in color)
        # one side runs along each lattice axis: start on one, turn at the corner they share
        v = [tuple(int(round(x * n)) for x in p) for p in t]
        a, b, c = next((a, b, c) for a in v for b in v for c in v if a != b != c and a[1] == b[1] and c[0] == b[0])
        paths.setdefault(name, []).append(f'M{a[0]} {a[1]}h{b[0] - a[0]}v{c[1] - b[1]}z')
    fmt = lambda x: f'{x:.5g}'
    outline = 'M' + 'L'.join(f'{x * n} {y * n}' for x, y in CORNERS) + 'Z'
    lines = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="gpusophila">',
             f'<g transform="matrix({fmt(E1[0] / n)} {fmt(E1[1] / n)} 0 {fmt(E2[1] / n)} 256 256)" stroke-width=".1" stroke-linejoin="round">',
             f'<path fill="{BACKGROUND_HEX}" d="{outline}"/>']
    lines += [f'<path fill="{c}" stroke="{c}" d="{"".join(d)}"/>' for c, d in sorted(paths.items(), key=lambda x: -len(x[1]))]
    return '\n'.join(lines + ['</g>', '</svg>']) + '\n'


if __name__ == '__main__':
    output = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent.parent / 'assets' / 'icon.svg'
    cells = triangulate(sample(render(draw_bouquet())))
    output.write_bytes(to_svg(cells).encode())
    print(f'{output}: {len(cells)} triangles')
