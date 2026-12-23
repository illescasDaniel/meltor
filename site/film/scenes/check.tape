Set Shell "bash"
Set FontSize 50
Set LineHeight 1.35
Set Padding 130
Set TypingSpeed 28ms
Set CursorBlink false
Set Theme { "background": "#0E1A22", "foreground": "#E4EEF0", "black": "#14202A", "red": "#E5484D", "green": "#19C3B1", "yellow": "#FFC46B", "blue": "#6EA8FE", "magenta": "#FF8A1F", "cyan": "#19C3B1", "white": "#E4EEF0", "cursor": "#FF8A1F" }

Hide
Type "cd ..; meltor() { node ../../packages/meltor/dist/cli.js $@; }; PS1='\[\e[35m\]$ \[\e[0m\]'; clear"
Enter
Sleep 500ms
Show
Sleep 100ms
Type "meltor video.ts --check"
Enter
Sleep 5s
