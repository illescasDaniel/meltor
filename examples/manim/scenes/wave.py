"""A point goes round a circle, and its height draws a wave."""
from look import AMBER, EMBER, PAPER, TEAL
from manim import *

config.background_color = PAPER


class Wave(Scene):
    def construct(self):
        turns = ValueTracker(0)
        circle = Circle(1.5, color=TEAL, stroke_width=6).move_to([-4.6, 0.6, 0])
        left, width = -2.4, 8.6

        def height(t):
            return circle.get_center() + 1.5 * np.array([np.cos(TAU * t), np.sin(TAU * t), 0])

        def on_wave(t):
            return np.array([left + width * t / 2, circle.get_center()[1] + 1.5 * np.sin(TAU * t), 0])

        axis = Line([left, 0.6, 0], [left + width, 0.6, 0], color=GREY, stroke_width=3)
        radius = always_redraw(lambda: Line(circle.get_center(), height(turns.get_value()), color=WHITE, stroke_width=4))
        across = always_redraw(lambda: DashedLine(height(turns.get_value()), on_wave(turns.get_value()), color=GREY, stroke_width=3))
        wave = always_redraw(lambda: ParametricFunction(on_wave, t_range=[0, max(0.001, turns.get_value()), 0.02], color=EMBER, stroke_width=8))
        dots = always_redraw(lambda: VGroup(Dot(height(turns.get_value()), 0.11, color=AMBER), Dot(on_wave(turns.get_value()), 0.11, color=AMBER)))

        self.play(Create(circle), Create(axis), run_time=0.8)
        self.add(radius, across, wave, dots)
        self.play(turns.animate(rate_func=smooth).set_value(2), run_time=4.5)
        self.wait(1)
