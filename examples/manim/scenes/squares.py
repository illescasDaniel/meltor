"""The first n odd numbers add up to n squared: each one is a corner around the square before."""
from look import AMBER, EMBER, PAPER, TEAL
from manim import *

import meltor

N = meltor.props.get("n", 5)
CELL = 0.8
config.background_color = PAPER


class Squares(Scene):
    def construct(self):
        origin = np.array([-5.6, -CELL * N / 2, 0])
        corners = VGroup()
        for k in range(N):
            cells = [(k, j) for j in range(k + 1)] + [(i, k) for i in range(k - 1, -1, -1)]
            color = interpolate_color(TEAL, EMBER, k / max(1, N - 1))
            corners.add(VGroup(*[
                RoundedRectangle(corner_radius=0.08, width=CELL * 0.9, height=CELL * 0.9, stroke_width=0, fill_opacity=1, color=color)
                .move_to(origin + CELL * np.array([i + 0.5, j + 0.5, 0])) for i, j in cells
            ]))

        said = Text("1", font_size=44).move_to([3.4, 0.7, 0])
        total = Text("= 1²", font_size=80, color=AMBER).move_to([3.4, -0.6, 0])
        self.play(GrowFromCenter(corners[0]), FadeIn(said, total), run_time=1)
        for k in range(1, N):
            new = Text(" + ".join(str(2 * i + 1) for i in range(k + 1)), font_size=44).move_to(said)
            self.play(
                LaggedStart(*[FadeIn(c, scale=0.3) for c in corners[k]], lag_ratio=0.1),
                Transform(said, new),
                Transform(total, Text(f"= {k + 1}²", font_size=80, color=AMBER).move_to(total)),
                run_time=1,
            )
            self.wait(0.2)
        self.play(LaggedStart(*[Indicate(c, color=AMBER, scale_factor=1.05) for c in corners], lag_ratio=0.1), run_time=1)
        self.wait(1)
