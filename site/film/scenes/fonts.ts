import { continueRender, delayRender, staticFile } from "remotion";

export const LOGO = "Climate Crisis", TEXT = "Familjen Grotesk", CODE = "Commit Mono";

/** Load the site's own fonts before the first frame is drawn. */
const wait = delayRender("fonts");
Promise.all([[LOGO, "climate-crisis"], [TEXT, "familjen-grotesk", "400 700"], [CODE, "commit-mono"]].map(async ([family, file, weight = "400"]) => {
  const face = new FontFace(family!, `url(${staticFile(`${file}.woff2`)})`, { weight });
  document.fonts.add(await face.load());
})).then(() => continueRender(wait));

/** Climate Crisis melts along its YEAR axis: 0 is solid, 1 is gone. */
export const melted = (amount: number) => ({ fontFamily: LOGO, fontVariationSettings: `"YEAR" ${1979 + 71 * Math.min(1, Math.max(0, amount))}` });
