"""A title for the lower left corner, to lay over something else: draw it with alpha: true."""
from look import AMBER, EMBER
from manim import *

import meltor


class Title(Scene):
    def construct(self):
        title = Text(meltor.props["title"], font_size=52, weight=BOLD, color=AMBER)
        text = Text(meltor.props["text"], font_size=30)
        words = VGroup(title, text).arrange(DOWN, aligned_edge=LEFT, buff=0.2)
        plate = RoundedRectangle(corner_radius=0.2, width=words.width + 0.9, height=words.height + 0.7, stroke_width=0, fill_color=BLACK, fill_opacity=0.55)
        bar = Rectangle(width=0.1, height=words.height, stroke_width=0, fill_color=EMBER, fill_opacity=1).next_to(words, LEFT, buff=0.2)
        VGroup(plate, bar, words).to_corner(DL, buff=0.7)

        self.play(FadeIn(plate, shift=RIGHT * 0.4), GrowFromEdge(bar, DOWN), run_time=0.5)
        self.play(FadeIn(title, shift=RIGHT * 0.3), FadeIn(text, shift=RIGHT * 0.3), run_time=0.5)
        self.wait(2)
        self.play(FadeOut(plate, bar, title, text), run_time=0.5)
