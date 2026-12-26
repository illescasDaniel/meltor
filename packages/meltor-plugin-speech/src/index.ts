/** Speech recognition on this computer: what was said in a file, and when each word was. */
export { LANGUAGES, type Heard, listen, type Listener, listener, type ListenOptions, type Part, part } from "./listen.ts";
export { downloadSize, installed, type ModelName, remove, setup, type SetupOptions } from "./setup.ts";
export { type Card, type CardOptions, cards, srt, type Word } from "./words.ts";
