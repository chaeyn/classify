"""Trace the owner-approved bot avatar PNGs into the SVG files next to this script.

Usage (needs pillow, numpy, scikit-image, potracer):
    python vectorize.py <png-dir>

<png-dir> holds avatar-01.png ... avatar-12.png: flat body on white, two dark
oval eyes, one white highlight per eye. The PNGs stay outside the repo.
"""

import math
import sys
from pathlib import Path

import numpy as np
import potrace
from PIL import Image
from scipy import ndimage
from skimage import measure

VIEW = 100
CONTENT = 90
TARGET_AREA = 0.62 * CONTENT * CONTENT
BODY = "#3B82F6"
EYE = "#1E3A8A"
HIGHLIGHT = "#FFFFFF"
NOTICE = "Generated for Classify with Grok image generation, owner-approved."


def fmt(value: float) -> str:
    return f"{value:.2f}".rstrip("0").rstrip(".")


def trace_body(mask: np.ndarray, place) -> str:
    smooth = ndimage.gaussian_filter(mask.astype(float), 3) > 0.5
    curves = potrace.Bitmap(~smooth).trace(turdsize=200, alphamax=1.1, opttolerance=0.4)
    outer = max(curves, key=lambda c: abs(polygon_area(c)))
    parts = [f"M{place(outer.start_point)}"]
    for segment in outer.segments:
        if segment.is_corner:
            parts.append(f"L{place(segment.c)}L{place(segment.end_point)}")
        else:
            parts.append(
                f"C{place(segment.c1)} {place(segment.c2)} {place(segment.end_point)}"
            )
    parts.append("Z")
    return "".join(parts)


def polygon_area(curve) -> float:
    points = [curve.start_point] + [s.end_point for s in curve.segments]
    return 0.5 * sum(
        a.x * b.y - b.x * a.y for a, b in zip(points, points[1:] + points[:1])
    )


def vectorize(png: Path) -> str:
    rgb = np.asarray(Image.open(png).convert("RGB")).astype(int)
    red, blue = rgb[..., 0], rgb[..., 2]
    body = ndimage.binary_fill_holes(red < 157)
    eyes_mask = ndimage.binary_fill_holes((red < 45) & (blue < 190))

    rows, cols = np.nonzero(body)
    height, width = rows.max() - rows.min(), cols.max() - cols.min()
    fit = CONTENT / max(height, width)
    scale = min(fit, math.sqrt(TARGET_AREA / body.sum()))
    cy, cx = (rows.max() + rows.min()) / 2, (cols.max() + cols.min()) / 2

    def x(value: float) -> float:
        return (value - cx) * scale + VIEW / 2

    def y(value: float) -> float:
        return (value - cy) * scale + VIEW / 2

    def place(point) -> str:
        return f"{fmt(x(point.x))} {fmt(y(point.y))}"

    path = trace_body(body, place)

    eyes = sorted(
        (r for r in measure.regionprops(measure.label(eyes_mask)) if r.area > 200),
        key=lambda r: r.area,
        reverse=True,
    )[:2]
    if len(eyes) != 2:
        raise SystemExit(f"{png.name}: expected two eyes, found {len(eyes)}")
    shapes = []
    for eye in sorted(eyes, key=lambda r: r.centroid[1]):
        ey, ex = eye.centroid
        rx, ry = eye.axis_minor_length / 2 * scale, eye.axis_major_length / 2 * scale
        tilt = -math.degrees(eye.orientation)
        rotate = (
            f' transform="rotate({fmt(tilt)} {fmt(x(ex))} {fmt(y(ey))})"'
            if abs(tilt) > 3
            else ""
        )
        shapes.append(
            f'<ellipse data-part="eye" cx="{fmt(x(ex))}" cy="{fmt(y(ey))}" '
            f'rx="{fmt(rx)}" ry="{fmt(ry)}"{rotate} fill="{EYE}"/>'
        )
        r0, c0, r1, c1 = eye.bbox
        inside = np.zeros_like(body)
        inside[r0:r1, c0:c1] = eye.image_filled & (red[r0:r1, c0:c1] > 200)
        spots = [s for s in measure.regionprops(measure.label(inside)) if s.area > 20]
        if spots:
            spot = max(spots, key=lambda s: s.area)
            sy, sx = spot.centroid
            radius = math.sqrt(spot.area / math.pi) * scale
            shapes.append(
                f'<circle data-part="highlight" cx="{fmt(x(sx))}" cy="{fmt(y(sy))}" '
                f'r="{fmt(radius)}" fill="{HIGHLIGHT}"/>'
            )

    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {VIEW} {VIEW}">\n'
        f"<!-- {NOTICE} -->\n"
        f'<path data-part="body" d="{path}" fill="{BODY}"/>\n'
        + "\n".join(shapes)
        + "\n</svg>\n"
    )


def main() -> None:
    source = Path(sys.argv[1])
    out = Path(__file__).parent
    for index in range(1, 13):
        name = f"avatar-{index:02d}"
        (out / f"{name}.svg").write_text(vectorize(source / f"{name}.png"))
        print(f"wrote {name}.svg")


if __name__ == "__main__":
    main()
