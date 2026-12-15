"""
Make annotations stick to what they point at.

For every annotation in scenes.json, this finds the small patch of the
recording under its `point` at its `from` time, then follows that patch
frame by frame (template matching) until its `to` time. The path is saved as
`track`: [[time, x, y], ...] in the same 0-1 phone-screen coordinates as
`point`, or [time, null, null] while the patch can't be found (scrolled away).
The player moves the dot, line and tag along it.

Run from the demo folder after changing scenes.json or a recording:
    uv run --with opencv-python-headless python tools/track.py
Annotations with "follow": false keep a fixed position.
"""
import json
import os
import sys

import cv2

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCENES = os.path.join(HERE, 'scenes.json')
STEP = 1 / 15          # seconds between tracked samples
MIN_SCORE = 0.55       # below this the patch counts as lost
PATCH_W, PATCH_H = 0.7, 0.05  # patch: a wide strip across the row, so it includes the words
REACH_Y, REACH_X = 0.15, 0.04  # how far it may move between samples; keeps it off look-alikes


def frame_at(cap, t):
    cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
    ok, f = cap.read()
    return f if ok else None


def track(video_path, crop, ann):
    cap = cv2.VideoCapture(video_path)
    vw, vh = cap.get(cv2.CAP_PROP_FRAME_WIDTH), cap.get(cv2.CAP_PROP_FRAME_HEIGHT)
    c = crop or {'x': 0, 'y': 0, 'w': vw, 'h': vh}
    x0, y0, cw, ch = int(c['x']), int(c['y']), int(c['w']), int(c['h'])

    def screen(f):
        return cv2.cvtColor(f[y0:y0 + ch, x0:x0 + cw], cv2.COLOR_BGR2GRAY)

    first = frame_at(cap, ann['from'])
    if first is None:
        return None
    s = screen(first)
    pw, ph = max(12, int(PATCH_W * cw)), max(12, int(PATCH_H * ch))
    px, py = ann['point'][0] * cw, ann['point'][1] * ch
    left = int(min(max(px - pw / 2, 0), cw - pw))
    top = int(min(max(py - ph / 2, 0), ch - ph))
    patch = s[top:top + ph, left:left + pw]
    off_x, off_y = px - left, py - top  # the point inside the patch

    out = []
    lx, ly = left, top  # where the patch was last seen
    t = ann['from']
    while t <= ann['to'] + 1e-6:
        f = frame_at(cap, t)
        if f is None:
            break
        sc = screen(f)
        # Search only near the last position, so an identical item elsewhere
        # (another voice note, another option) can't steal the match.
        ry, rx = int(REACH_Y * ch), int(REACH_X * cw)
        wx0, wy0 = max(0, lx - rx), max(0, ly - ry)
        wx1, wy1 = min(cw, lx + pw + rx), min(ch, ly + ph + ry)
        res = cv2.matchTemplate(sc[wy0:wy1, wx0:wx1], patch, cv2.TM_CCOEFF_NORMED)
        _, score, _, loc = cv2.minMaxLoc(res)
        if score >= MIN_SCORE:
            lx, ly = wx0 + loc[0], wy0 + loc[1]
            out.append([round(t, 3), round((lx + off_x) / cw, 4), round((ly + off_y) / ch, 4)])
        else:
            out.append([round(t, 3), None, None])
        t += STEP
    cap.release()
    return simplify(out)


def simplify(path):
    """Drop samples that a straight line between neighbours already gives."""
    if len(path) < 3:
        return path
    keep = [path[0]]
    for i in range(1, len(path) - 1):
        a, b, c = keep[-1], path[i], path[i + 1]
        if None in (a[1], b[1], c[1]) or (a[1] is None) != (b[1] is None):
            keep.append(b)
            continue
        k = (b[0] - a[0]) / (c[0] - a[0])
        ix, iy = a[1] + (c[1] - a[1]) * k, a[2] + (c[2] - a[2]) * k
        if abs(ix - b[1]) > 0.002 or abs(iy - b[2]) > 0.002:
            keep.append(b)
    keep.append(path[-1])
    return keep


def main():
    with open(SCENES) as fh:
        data = json.load(fh)
    for sid, sc in data['scenes'].items():
        video = os.path.join(HERE, sc['video'])
        for i, ann in enumerate(sc.get('annotations', [])):
            if ann.get('follow') is False or not ann.get('point'):
                ann.pop('track', None)
                continue
            path = track(video, sc.get('crop'), ann)
            if path:
                ann['track'] = path
                moved = max(abs(p[2] - ann['point'][1]) for p in path if p[2] is not None) if any(p[2] is not None for p in path) else 0
                lost = sum(1 for p in path if p[1] is None)
                print(f'{sid} #{i + 1} "{ann.get("text", "")[:30]}": {len(path)} keys, moves up to {moved:.3f}, lost {lost}')
    with open(SCENES, 'w') as fh:
        json.dump(data, fh, indent=2, ensure_ascii=False)
        fh.write('\n')


if __name__ == '__main__':
    sys.exit(main())
