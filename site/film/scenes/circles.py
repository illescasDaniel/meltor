"""Meltor's melting play button as a Fourier series: circles that turn on the edge of each other, and a pen on the last one."""
from pathlib import Path

import numpy as np
from manim import *

PAPER, GRID, INK, TEAL, MOLTEN = "#FFE9CF", "#F6D7B3", "#14202A", "#0F9F92", "#FF8A1F"
AMBER, EMBER = "#FFC46B", "#E5484D"
COUNT, SAMPLES, MIDDLE = 60, 4096, np.array([3.0, 0.0, 0.0])
# The bold of ../../public/fonts/familjen-grotesk.woff2, under the same licence (OFL): Manim reads no .woff2.
FONT = Path(__file__).with_name("familjen-grotesk-bold.ttf")
# The icon: a tile, two brackets, the button and its drop.
*_, BUTTON, DROP = SVGMobject(Path(__file__).parents[3] / "assets/icon.svg")
VGroup(BUTTON, DROP).scale(6.6 / BUTTON.height, about_point=BUTTON.get_center()).shift(MIDDLE - BUTTON.get_center())


def outline():
    """Points along the button, all at the same distance, as complex numbers around its middle."""
    curves = BUTTON.get_cubic_bezier_tuples()
    points = np.concatenate([[bezier(c)(t) for t in np.linspace(0, 1, 60, endpoint=False)] for c in curves]) - MIDDLE
    z = points[:, 0] + 1j * points[:, 1]
    z = np.append(z, z[0])
    way = np.append(0, np.cumsum(np.abs(np.diff(z))))
    at = np.linspace(0, way[-1], SAMPLES, endpoint=False)
    return np.interp(at, way, z.real) + 1j * np.interp(at, way, z.imag)


Z = np.fft.fft(outline()) / SAMPLES
TURNS = np.fft.fftfreq(SAMPLES, 1 / SAMPLES)
BIGGEST = [i for i in np.argsort(-np.abs(Z)) if i != 0][:COUNT]


def joints(s):
    """The centre of every circle, then the pen, when the part s of the way is done."""
    steps = [Z[0], *(Z[i] * np.exp(2j * np.pi * TURNS[i] * s) for i in BIGGEST)]
    at = np.cumsum(steps)
    return np.stack([at.real, at.imag, 0 * at.real], 1) + MIDDLE


LINE = np.array([joints(s)[-1] for s in np.linspace(0, 1, 1441)])


class Circles(MovingCameraScene):
    def construct(self):
        self.camera.background_color = PAPER
        grid = VGroup(*(Line([x, -5, 0], [x, 5, 0]) for x in np.arange(-8, 8.1, 0.5)), *(Line([-8, y, 0], [8, y, 0]) for y in np.arange(-5, 5.1, 0.5)))
        self.add(grid.set_stroke(GRID, 2))

        time = ValueTracker(0)
        way = lambda: float(np.interp(time.get_value(), [0, 3], [0, 1]))

        def machine():
            at, group = joints(way()), VGroup()
            for k in range(COUNT):
                r = np.linalg.norm(at[k + 1] - at[k])
                group.add(Circle(r).move_to(at[k]).set_stroke(TEAL, 3.5, 0.75))
            group.add(VMobject(joint_type=LineJointType.ROUND).set_points_as_corners(at).set_stroke(INK, 4))
            return group.add(Dot(at[-1], 0.075, color=INK))

        def line():
            n = max(2, int(way() * (len(LINE) - 1)) + 1)
            return VMobject(joint_type=LineJointType.ROUND).set_points_as_corners([*LINE[: n - 1], joints(way())[-1]]).set_stroke(MOLTEN, 16)

        def camera(frame):
            t = time.get_value()
            k = smooth(np.clip((t - 0.5) / 1.5, 0, 1))
            frame.set(width=interpolate(3.4, config.frame_width, k)).move_to(interpolate(joints(way())[-1], ORIGIN, k))

        drawing, circles = always_redraw(line), always_redraw(machine)
        self.add(drawing, circles)
        self.add(self.camera.frame.add_updater(camera))

        with register_font(str(FONT)):
            count = Text(f"{COUNT} circles", font="Familjen Grotesk", weight=BOLD, color=INK).set(height=0.86)
            says = Text("draw one line", font="Familjen Grotesk", weight=BOLD, color="#C2410C").set(height=0.62)
        count.move_to([-6.3, -2.05, 0], LEFT)
        says.move_to([-6.3, -3.05, 0], LEFT)

        clock = lambda until: time.animate(run_time=until - time.get_value(), rate_func=linear).set_value(until)
        self.play(clock(1.5))
        self.play(clock(2), FadeIn(count, shift=UP * 0.4, run_time=0.4))
        self.play(clock(2.5), FadeIn(says, shift=UP * 0.4, run_time=0.4))
        self.play(clock(3))
        # On the beat the line is closed: it fills, and a drop falls.
        for m in (drawing, circles, self.camera.frame):
            m.clear_updaters()
        button = VMobject(joint_type=LineJointType.ROUND).set_points_as_corners([*LINE, LINE[0]]).set_stroke([AMBER, MOLTEN, EMBER], 16)
        button.set_fill([AMBER, MOLTEN, EMBER], 1).set_sheen_direction(DOWN)
        drop = DROP.set_fill(EMBER, 1).set_stroke(width=0)
        self.remove(drawing)
        self.add(drop, button, circles)
        self.play(FadeOut(circles, run_time=0.3), button.animate(run_time=0.5, rate_func=there_and_back).scale(1.06), drop.animate(run_time=1, rate_func=lambda t: t * t).shift(DOWN * 4))
