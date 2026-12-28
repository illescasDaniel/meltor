/**
 * Sources that a project uses more than once, as Shotcut writes a dissolve: its two tracks are cuts of the clips before and after
 * it. movit keeps one input for each source, and a frame that a CPU transition or filter takes out of movit on the way leaves that
 * input behind: the dissolve is black where it should show the first clip, and what follows it is green. So in the copy that is
 * rendered each of those cuts gets a source of its own.
 */
import { type Element, elements, walk } from "./xml.ts";

/** Changes the copy of a project that is rendered; the picture is the one that melt makes without a graphics card. */
export function ownSources(copy: Element): void {
  const all = [...walk(copy)], byId = new Map(all.filter((e) => e.attrs["id"]).map((e) => [e.attrs["id"]!, e])), uses = new Map<string, number>(), timeline = all.findLast((e) => e.tag === "tractor");
  for (const e of all) if (e.tag === "entry" || e.tag === "track") uses.set(e.attrs["producer"]!, (uses.get(e.attrs["producer"]!) ?? 0) + 1);
  const cuts = new Set(all.filter((e) => e.tag === "entry" && elements(e, "filter").length));
  for (const t of all) if (t.tag === "tractor" && t !== timeline) for (const track of elements(t, "track")) {
    const of = byId.get(track.attrs["producer"]!);
    for (const c of of?.tag === "playlist" ? elements(of, "entry") : [track]) cuts.add(c);
  }
  for (const cut of cuts) {
    const id = cut.attrs["producer"]!, source = byId.get(id), n = uses.get(id) ?? 0;
    if (n < 2 || (source?.tag !== "producer" && source?.tag !== "chain")) continue;
    const own = structuredClone(source), at = copy.children.indexOf(source);
    if (at < 0) continue;
    own.attrs["id"] = `${id}-cut${n}`;
    copy.children.splice(at + 1, 0, own);
    cut.attrs["producer"] = own.attrs["id"];
    uses.set(id, n - 1);
  }
}
